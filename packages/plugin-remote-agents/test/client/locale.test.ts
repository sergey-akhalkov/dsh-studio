import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { EN, NS, RU, registerLocale, translateEn } from '../../src/client/locale.js'

describe('remote-agents Client locale', () => {
  it('uses the plugin namespace and keeps English keys plus Russian translations', () => {
    expect(NS).toBe('dsh-studio-remote-agents')
    expect(EN['Remote agents']).toBe('Remote agents')
    expect(RU['Remote agents']).toBe('Удалённые агенты')
    expect(RU['Remote subordinary agents']).toBe('Удалённые подчинённые агенты')
    expect(RU['Lead agent']).toBe('Ведущий агент')
    expect(Object.values(RU).every((value) => value.trim() !== '')).toBe(true)
  })

  it('interpolates named parameters and leaves missing parameters intact', () => {
    expect(translateEn('PC: {node}', { node: 'pc-b' })).toBe('PC: pc-b')
    expect(translateEn('PC: {node}')).toBe('PC: {node}')
    expect(translateEn('PC: {node}', {})).toBe('PC: {node}')
  })

  it('registers English and Russian dictionaries and binds the namespace', () => {
    const registered: [string, string][] = []
    const locale = {
      register: (ns: string, tag: string) => {
        registered.push([ns, tag])
        return () => undefined
      },
      bind: () => (key: string) => `bound:${key}`,
    }
    const t = registerLocale(
      {
        effect(callback) {
          callback()
        },
      },
      locale,
    )
    expect(registered).toEqual([
      [NS, 'en'],
      [NS, 'ru'],
    ])
    expect(t('Remote agents')).toBe('bound:Remote agents')
  })

  it('has a dictionary entry for every literal translation key used by Client surfaces', () => {
    const directory = new URL('../../src/client/', import.meta.url)
    const missing: string[] = []
    for (const file of [
      'workspace-indicator.tsx',
      'session.tsx',
      'settings.tsx',
      'activities.ts',
      'surfaces.ts',
      'index.tsx',
      'onboarding.ts',
      'roles.ts',
      'sections.ts',
      'tree.ts',
      'workspace-actions.ts',
    ]) {
      const source = readFileSync(new URL(file, directory), 'utf8')
      for (const match of source.matchAll(/\bt\(\s*(['"])((?:\\.|(?!\1).)*)\1/gs)) {
        const raw = match[2] ?? ''
        const key = raw
          .replaceAll("\\'", "'")
          .replaceAll('\\"', '"')
          .replaceAll('\\u2019', '\u2019')
        if (RU[key] === undefined) missing.push(`${file}: ${key}`)
      }
    }
    expect(missing).toEqual([])
  })
})
