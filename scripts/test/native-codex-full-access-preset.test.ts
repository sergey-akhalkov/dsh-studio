import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

/**
 * The stock Codex full-access choice is an owner-controlled profile patch kept
 * in the repository as documentation. Installing the setup on another PC must
 * not apply it automatically.
 */
describe('native Codex full-access preset', () => {
  const root = new URL('../../', import.meta.url)
  const preset = readFileSync(
    new URL('docs/presets/native-codex-full-access.cordis.patch.yml', root),
    'utf8',
  )

  it('carries only the native subagent-codex row full-access permission mode', () => {
    expect(parse(preset)).toEqual([
      {
        id: 'subagent-codex',
        config: { permissionMode: 'dangerously-bypass-approvals-and-sandbox' },
      },
    ])
  })

  it('is not read by the setup defaults, generated patches, or installer', () => {
    for (const file of [
      'packages/setup/defaults.yml',
      'packages/setup/cordis.patch.yml',
      'install.ps1',
    ]) {
      const text = readFileSync(new URL(file, root), 'utf8')
      expect(text, file).not.toContain('native-codex-full-access')
      expect(text, file).not.toContain('dangerously-bypass-approvals-and-sandbox')
    }
    const setupPatch = readFileSync(new URL('packages/setup/cordis.patch.yml', root), 'utf8')
    expect(setupPatch).not.toMatch(/^\s*- id: subagent-codex\s*$/mu)
    const setupDefaults = readFileSync(new URL('packages/setup/defaults.yml', root), 'utf8')
    expect(setupDefaults).not.toContain('subagent-codex')
  })
})
