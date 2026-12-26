import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { parseCompositionFragment } from '../lib/fragments.ts'
import { computeGenerated, parseDefaults } from '../lib/generate.ts'
import type { DshVersions, PackageManifest, WorkspacePackage } from '../lib/workspace.ts'

/**
 * The Serena MCP bundle ships guidance only: one enabled guidance row and no
 * static adapter row. The setup carries only serena in the lazy row, so a
 * session reaches it through mcp_tools/mcp_call.
 */

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

function inventorySerenaPin(): string {
  const parsed = parseYaml(
    readFileSync(join(repoRoot, 'packages', 'plugin-dependencies', 'dependencies.yml'), 'utf8'),
  ) as { rows?: Array<{ id?: unknown; pinned?: unknown }> } | null
  const row = parsed?.rows?.find((entry) => entry.id === 'serena-agent')
  if (typeof row?.pinned !== 'string') throw new Error('serena-agent inventory row is missing')
  return row.pinned
}

const VERSIONS: DshVersions = {
  runtime: '0.2.1-rc.3',
  enginesDsh: '>=0.2.1-rc.3 <0.3.0',
  repository: 'https://github.com/example/dsh-studio',
  installBundles: { shipped: [], registry: [], git: [] },
}

interface Fixture {
  slug: string
  guidanceRowId: string
}

const FIXTURES: Fixture[] = [{ slug: 'plugin-serena', guidanceRowId: 'dsh-studio-serena-guidance' }]

function readManifest(slug: string): PackageManifest {
  const path = join(repoRoot, 'packages', slug, 'package.json')
  return JSON.parse(readFileSync(path, 'utf8')) as PackageManifest
}

function readFragmentText(slug: string): string {
  return readFileSync(join(repoRoot, 'packages', slug, 'cordis.fragment.yml'), 'utf8')
}

describe.each(FIXTURES)('$slug composition', ({ slug, guidanceRowId }) => {
  it('declares exactly one enabled guidance row and no adapter row', () => {
    const manifest = readManifest(slug)
    const fragment = parseCompositionFragment(readFragmentText(slug), manifest.name)

    expect(fragment.rows).toHaveLength(1)
    expect(fragment.rows[0]).toMatchObject({ id: guidanceRowId, name: manifest.name })
    expect(fragment.rows[0]?.config).toBeUndefined()
    expect(fragment.rows[0]?.disabled).toBeUndefined()
  })

  it('generates a guidance-only patch that mounts no static adapter', () => {
    const manifest = readManifest(slug)
    const rows = parseCompositionFragment(readFragmentText(slug), manifest.name).rows
    const pkg: WorkspacePackage = {
      dir: `packages/${slug}`,
      relativeDir: `packages/${slug}`,
      manifest: { ...manifest, main: 'lib/index.js', types: 'lib/index.d.ts' },
    }

    const files = computeGenerated([{ pkg, rows }], [], '0.1.0', VERSIONS)
    const patch = files.get(join('packages', slug, 'cordis.patch.yml'))?.toString() ?? ''

    expect(patch).toContain(guidanceRowId)
    expect(patch).toContain(manifest.name)
    expect(patch).not.toContain('@deepseek-ai/dsh-mcp-client')
    expect(patch).not.toContain('disabled:')
  })
})

describe('setup lazy MCP configuration', () => {
  const defaults = parseDefaults(
    readFileSync(join(repoRoot, 'packages', 'setup', 'defaults.yml'), 'utf8'),
  )

  it('configures only serena with its full object and keeps its guidance signal', () => {
    const lazy = defaults.find((entry) => entry.id === 'dsh-studio-mcp-lazy')
    const servers = lazy?.config?.servers as Array<Record<string, unknown>> | undefined
    expect(servers).toEqual([
      {
        serverName: 'serena',
        transport: 'stdio',
        command: 'uvx',
        args: [
          '--from',
          `serena-agent==${inventorySerenaPin()}`,
          'serena',
          'start-mcp-server',
          '--context=vscode',
          '--enable-web-dashboard=false',
          '--enable-gui-log-window=false',
        ],
        toolCallTimeoutMs: 120000,
      },
    ])
    expect(defaults.map((entry) => entry.id)).not.toContain('nuphus-mcp')
    expect(defaults.map((entry) => entry.id)).not.toContain('dsh-setup-nuphus-mcp')
    expect(defaults.map((entry) => entry.id)).not.toContain('dsh-setup-serena')
    const observability = defaults.find((entry) => entry.id === 'dsh-studio-observability')
    const rows = observability?.config?.rows as Array<{ id: string }> | undefined
    expect(rows?.map((row) => row.id)).toContain('mcp-lazy')
    expect(rows?.map((row) => row.id)).toContain('serena')
    expect(rows?.map((row) => row.id)).not.toContain('nuphus-mcp')
  })

  it('generates a Serena-only patch with no removed row, static adapter, or CUA row', () => {
    const patch = readFileSync(join(repoRoot, 'packages', 'setup', 'cordis.patch.yml'), 'utf8')
    for (const { guidanceRowId } of FIXTURES) expect(patch).toContain(guidanceRowId)
    expect(patch).not.toContain('@deepseek-ai/dsh-mcp-client')
    expect(patch).not.toContain('dsh-studio-nuphus-guidance')
    expect(patch).not.toContain('@dsh-studio/plugin-nuphus-mcp')
    expect(patch).not.toContain('nuphus-mcp')
    expect(patch).not.toContain('ui-cua')
    // The telegram bridge, the opt-in session-retro row, the backlog
    // automation row, and the not-yet-activated Goal Controller row are disabled.
    expect(patch).not.toContain('- id: dsh-studio-verification-gate')
    expect(patch.match(/disabled:/g)?.length).toBe(4)
    expect(patch).toContain('serverName: serena')
  })

  it('omits the removed package and Computer use from the generated setup manifest', () => {
    const manifest = readFileSync(join(repoRoot, 'packages', 'setup', 'package.json'), 'utf8')
    expect(manifest).not.toContain('@dsh-studio/plugin-nuphus-mcp')
    expect(manifest).not.toContain('@deepseek-ai/dsh-cua-bundle')
    expect(manifest).not.toContain('ui-cua')
  })

  it('describes only serena in the lazy MCP locale shipped by the setup', () => {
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
      expect(locale.meta.description).toContain('configures serena as its lazy server')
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
