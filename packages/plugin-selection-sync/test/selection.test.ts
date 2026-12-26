import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { formatSelection, readSelection } from '../src/host/selection.ts'

const roots: string[] = []

const SETUP_PATCH = [
  '- insert:',
  '    - id: default-on',
  '      name: "@dsh-studio/plugin-a"',
  '    - id: default-off',
  '      name: "@dsh-studio/plugin-b"',
  '      disabled: true',
  '    - id: configured-default',
  '      name: "@dsh-studio/plugin-c"',
  '      config:',
  '        value: 1',
  '- id: default-on',
  '  config:',
  '    value: 2',
  '',
].join('\n')

function fixture(profilePatch?: string): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-selection-'))
  roots.push(root)
  const setupDir = join(root, 'node_modules', '@dsh-studio', 'setup')
  mkdirSync(setupDir, { recursive: true })
  writeFileSync(join(setupDir, 'cordis.patch.yml'), SETUP_PATCH)
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@dsh-studio/setup', 'third-party'] } },
    }),
  )
  if (profilePatch !== undefined) writeFileSync(join(root, 'cordis.patch.yml'), profilePatch)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('readSelection', () => {
  it('combines shipped disablement with literal profile toggles', () => {
    const snapshot = readSelection(
      fixture(
        [
          '- id: default-on',
          '  disabled: true',
          '- id: default-off',
          '  disabled: false',
          '- id: unrelated',
          '  disabled: true',
          '',
        ].join('\n'),
      ),
      'desktop',
    )
    expect(snapshot).toEqual({
      schemaVersion: 1,
      profile: 'desktop',
      bundles: ['@deepseek-ai/dsh-base', '@dsh-studio/setup', 'third-party'],
      plugins: {
        'configured-default': true,
        'default-off': true,
        'default-on': false,
      },
    })
  })

  it('lets the last literal override win and ignores an expression without disturbing it', () => {
    const snapshot = readSelection(
      fixture(
        [
          '- id: default-off',
          '  disabled: false',
          '- id: default-off',
          '  disabled: !!js "process.platform === \'win32\'"',
          '- id: default-on',
          '  disabled: true',
          '- id: default-on',
          '  disabled: false',
          '- id: default-on',
          '  disabled: true',
          '',
        ].join('\n'),
      ),
      'work',
    )
    expect(snapshot.profile).toBe('work')
    expect(snapshot.plugins).toEqual({
      'configured-default': true,
      'default-off': true,
      'default-on': false,
    })
  })

  it('returns to the bundled default when a profile override is removed', () => {
    const snapshot = readSelection(fixture(), 'desktop')
    expect(snapshot.plugins).toEqual({
      'configured-default': true,
      'default-off': false,
      'default-on': true,
    })
  })

  it('formats one deterministic trailing-newline document', () => {
    const snapshot = readSelection(fixture(), 'desktop')
    const text = formatSelection(snapshot)
    expect(text.endsWith('\n')).toBe(true)
    expect(JSON.parse(text)).toEqual(snapshot)
    expect(text).toBe(formatSelection(readSelection(fixture(), 'desktop')))
  })

  it('refuses a profile without its manifest or installed setup patch', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-selection-empty-'))
    roots.push(root)
    expect(() => readSelection(root, 'desktop')).toThrow(/profile manifest is missing/)
    writeFileSync(join(root, 'package.json'), '{}')
    expect(() => readSelection(root, 'desktop')).toThrow(
      /installed @dsh-studio\/setup patch is missing/,
    )
  })
})
