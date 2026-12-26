import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseDefaults } from '../lib/generate.ts'

/**
 * The setup ships the lazy MCP bundle inert: its row is disabled and its
 * server list stays empty, so no proxy tool schema reaches a fresh session.
 */

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

describe('setup lazy MCP default', () => {
  const defaults = parseDefaults(
    readFileSync(join(repoRoot, 'packages', 'setup', 'defaults.yml'), 'utf8'),
  )

  it('mounts the lazy proxy row disabled and configures no servers or signal row', () => {
    const lazy = defaults.find((entry) => entry.id === 'dsh-studio-mcp-lazy')
    expect(lazy).toMatchObject({ id: 'dsh-studio-mcp-lazy', disabled: true })
    expect(lazy?.config).toBeUndefined()
    const observability = defaults.find((entry) => entry.id === 'dsh-studio-observability')
    const rows = observability?.config?.rows as Array<{ id: string }> | undefined
    expect(rows?.map((row) => row.id)).not.toContain('mcp-lazy')
    expect(rows?.map((row) => row.id)).not.toContain('nuphus-mcp')
    expect(defaults.map((entry) => entry.id)).not.toContain('nuphus-mcp')
    expect(defaults.map((entry) => entry.id)).not.toContain('dsh-setup-nuphus-mcp')
  })

  it('generates a setup patch with the lazy row disabled and no static adapter or removed row', () => {
    const patch = readFileSync(join(repoRoot, 'packages', 'setup', 'cordis.patch.yml'), 'utf8')
    expect(patch).toContain('dsh-studio-mcp-lazy')
    expect(patch).toMatch(/dsh-studio-mcp-lazy[\s\S]{0,200}disabled: true/u)
    expect(patch).not.toContain('@deepseek-ai/dsh-mcp-client')
    expect(patch).not.toContain('dsh-studio-nuphus-guidance')
    expect(patch).not.toContain('@dsh-studio/plugin-nuphus-mcp')
    expect(patch).not.toContain('nuphus-mcp')
    expect(patch).not.toContain('ui-cua')
    expect(patch).not.toContain('- id: dsh-studio-verification-gate')
  })

  it('omits the removed packages and Computer use from the generated setup manifest', () => {
    const manifest = readFileSync(join(repoRoot, 'packages', 'setup', 'package.json'), 'utf8')
    expect(manifest).not.toContain('@dsh-studio/plugin-nuphus-mcp')
    expect(manifest).not.toContain('@deepseek-ai/dsh-cua-bundle')
    expect(manifest).not.toContain('ui-cua')
    expect(manifest).toContain('@dsh-studio/plugin-mcp-lazy')
  })

  it('describes the generic lazy MCP bundle without claiming a shipped server', () => {
    for (const path of [
      join(repoRoot, 'packages', 'plugin-mcp-lazy', 'locale', 'en.json'),
      join(
        repoRoot,
        'packages',
        'setup',
        'node_modules',
        '@dsh-studio',
        'plugin-mcp-lazy',
        'locale',
        'en.json',
      ),
    ]) {
      const locale = JSON.parse(readFileSync(path, 'utf8')) as {
        meta: { description: string }
      }
      expect(locale.meta.description).toContain('ships no lazy servers')
      expect(locale.meta.description).toContain('mounts this row disabled')
      expect(locale.meta.description).not.toMatch(/nuphus/i)
    }
  })
})

describe('setup change-delegation defaults', () => {
  const defaults = parseDefaults(
    readFileSync(join(repoRoot, 'packages', 'setup', 'defaults.yml'), 'utf8'),
  )

  it('pins the native Codex reviewer and mounts the rule on the OpenSpec row', () => {
    const codex = defaults.find((entry) => entry.id === 'dsh-studio-codex-subagent')
    expect(codex).toBeUndefined()
    const workflows = defaults.find((entry) => entry.id === 'dsh-studio-workflows')
    expect(workflows?.config?.reviewers).toMatchObject({
      codex: { provider: 'codex', fallback: 'flash' },
      flash: { provider: 'spawn', model: 'deepseek-flash', reasoningEffort: 'max' },
    })
    const observability = defaults.find((entry) => entry.id === 'dsh-studio-observability')
    const rows = observability?.config?.rows as
      | Array<{ id: string; mounted?: Record<string, string> }>
      | undefined
    expect(rows?.find((row) => row.id === 'openspec')?.mounted).toEqual({
      section: 'dsh-studio:change-delegation',
      skill: 'openspec-propose',
    })
  })
})
