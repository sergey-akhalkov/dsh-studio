import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

interface ThemeFile {
  readonly label: string
  readonly tokens: {
    readonly light: Readonly<Record<string, string>>
    readonly dark: Readonly<Record<string, string>>
  }
}

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const themePath = join(packageDir, 'assets', 'themes', 'design-diff.json')
const theme = JSON.parse(readFileSync(themePath, 'utf8')) as ThemeFile
const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
  readonly files: readonly string[]
}
const colorTokens = [
  '--bg',
  '--paper',
  '--ink',
  '--ink-2',
  '--ink-3',
  '--line',
  '--line-2',
  '--fill',
  '--accent',
  '--accent-bg',
  '--ok',
  '--ok-bg',
  '--err',
  '--err-bg',
  '--warn',
  '--warn-bg',
  '--head-bg',
  '--head-fg',
] as const
const roleTokens = {
  light: {
    '--ok': '#1b6e35',
    '--ok-bg': '#e4efe5',
    '--warn': '#1d5fbf',
    '--warn-bg': '#e4ecf8',
    '--err': '#a3251b',
    '--err-bg': '#f7e3e0',
  },
  dark: {
    '--ok': '#8cc79a',
    '--ok-bg': '#1c3122',
    '--warn': '#7fb2ff',
    '--warn-bg': '#16305a',
    '--err': '#f0928a',
    '--err-bg': '#3a1d1a',
  },
} as const

describe('Design diff theme asset', () => {
  it('is published by the plugin as the approved theme', () => {
    expect(theme.label).toBe('Design diff')
    expect(manifest.files).toContain('assets/themes/design-diff.json')
  })

  it('defines every required color token in both modes', () => {
    for (const mode of ['light', 'dark'] as const) {
      for (const token of colorTokens) expect(theme.tokens[mode][token]).toBeTypeOf('string')
    }
  })

  it('keeps green new, blue changed and red removed role colors', () => {
    for (const mode of ['light', 'dark'] as const) {
      for (const [token, value] of Object.entries(roleTokens[mode])) {
        expect(theme.tokens[mode][token]).toBe(value)
      }
    }
  })
})
