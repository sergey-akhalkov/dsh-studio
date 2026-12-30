import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const assetsDir = join(packageDir, 'assets')
const contractAsset = readFileSync(join(assetsDir, 'working-principles', 'contract.md'), 'utf8')
const verifyAsset = readFileSync(join(assetsDir, 'verify-change', 'SKILL.md'), 'utf8')

interface SkillInvocationShape {
  modelInvocable: boolean
  userInvocable: boolean
}

interface SkillCandidateShape {
  name: string
  description: string
  invocation: SkillInvocationShape
  provider: string
  source: string
  rank: number
  resourceBase?: { kind: string; path: string }
  locator?: unknown
}

interface SkillDefinitionShape {
  name: string
  description: string
  content: string
}

interface SkillProviderShape {
  name: string
  list: () => Promise<SkillCandidateShape[]>
  get: (
    candidate: SkillCandidateShape,
    options: { signal?: AbortSignal },
  ) => Promise<SkillDefinitionShape | undefined>
}

interface PromptSectionShape {
  name: string
  order: number
  text: string
  interpolate?: boolean
}

interface FakeContext {
  skills: { registerProvider: (create: () => SkillProviderShape) => void }
  systemPrompt: {
    section: (section: PromptSectionShape) => void
    variable: (name: string, provider: () => string | undefined) => void
  }
}

interface PluginModule {
  name: string
  inject: string[]
  apply: (ctx: FakeContext, config?: { alwaysOn?: boolean }) => void
}

async function loadPlugin(): Promise<PluginModule> {
  const file = join(packageDir, 'lib', 'index.js')
  if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
  return (await import(pathToFileURL(file).href)) as unknown as PluginModule
}

function createContext(): {
  ctx: FakeContext
  providers: SkillProviderShape[]
  sections: PromptSectionShape[]
} {
  const providers: SkillProviderShape[] = []
  const sections: PromptSectionShape[] = []
  const ctx: FakeContext = {
    skills: {
      registerProvider(create: () => SkillProviderShape): void {
        providers.push(create())
      },
    },
    systemPrompt: {
      section(section: PromptSectionShape): void {
        sections.push(section)
      },
      variable(): void {
        // The fallback section has no prompt variables.
      },
    },
  }
  return { ctx, providers, sections }
}

function frontmatter(asset: string): { name: string; description: string } {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(asset)?.[1] ?? ''
  const name = /^name:\s*(.+)$/m.exec(block)?.[1]?.trim() ?? ''
  const raw = /^description:\s*>\s*\n([\s\S]*)$/m.exec(block)?.[1] ?? ''
  const description = raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(' ')
  return { name, description }
}

const collapse = (text: string): string => text.split(/\s+/).filter(Boolean).join(' ')

describe('working-principles plugin', () => {
  it('exports the package identity and both injected services', async () => {
    const plugin = await loadPlugin()
    expect(plugin.name).toBe('@dsh-studio/plugin-working-principles')
    expect(plugin.inject).toEqual(['skills', 'systemPrompt'])
  })

  it('lists only verify-change under its bundled provider', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)

    expect(providers).toHaveLength(1)
    const provider = providers[0]
    expect(provider?.name).toBe('dsh-studio-working-principles')
    const candidates = (await provider?.list()) ?? []
    expect(candidates.map((candidate) => candidate.name)).toEqual(['verify-change'])
    for (const candidate of candidates) {
      expect(candidate).toMatchObject({
        invocation: { modelInvocable: true, userInvocable: true },
        provider: 'dsh-studio-working-principles',
        source: 'bundled',
        rank: 600,
        resourceBase: { kind: 'directory' },
      })
      expect(String(candidate.locator).replaceAll('\\', '/')).toMatch(/SKILL\.md$/)
    }
  })

  it('keeps the catalog description identical to verify-change frontmatter', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const candidate = (await providers[0]?.list())?.[0]
    expect(candidate).toBeDefined()
    if (candidate === undefined) return
    expect(collapse(candidate.description)).toBe(collapse(frontmatter(verifyAsset).description))
    expect(frontmatter(verifyAsset).name).toBe('verify-change')
  })

  it('registers the working-principles contract as an always-on section', async () => {
    const plugin = await loadPlugin()
    const { ctx, sections } = createContext()
    plugin.apply(ctx)

    expect(sections).toHaveLength(1)
    const section = sections[0]
    expect(section?.name).toBe('dsh-studio:working-principles')
    expect(section?.order).toBe(110)
    expect(section?.text.startsWith(contractAsset)).toBe(true)
    const footer = section?.text.slice(contractAsset.length) ?? ''
    expect(footer).toContain('stop working principles')
    expect(footer).toContain('normal mode')
    expect(footer).toContain('alwaysOn: false')
    expect(footer).not.toContain('/working-principles')
    const rendered = section?.text ?? ''
    const size = Buffer.byteLength(rendered, 'utf8')
    expect(
      size,
      `${'@dsh-studio/plugin-working-principles'} assembled section with footer is ${size} bytes; budget is 2000`,
    ).toBeLessThanOrEqual(2000)
    const text = collapse(section?.text ?? '')
    expect(text).toContain('every workflow')
    expect(text).toContain('ask_user_question')
    expect(text).toContain('(Recommended)')
    expect(text).toContain('not an answer or consent')
    expect(text).not.toContain(['workflows', '('].join(''))
    expect(text).not.toContain('job_output')
    expect(text).not.toContain('goal_creation_policy')
    expect(text).not.toContain('work_checkpoint')
  })

  it('has no goal-policy prompt variables after the simplification', async () => {
    const plugin = await loadPlugin()
    const { ctx, sections } = createContext()
    const variables: string[] = []
    ctx.systemPrompt.variable = (name: string): void => {
      variables.push(name)
    }
    plugin.apply(ctx)
    expect(variables).toEqual([])
    expect(sections).toHaveLength(1)
  })

  it('skips only the always-on section when asked to via configuration', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers, sections } = createContext()
    plugin.apply(ctx, { alwaysOn: false })

    expect(sections).toHaveLength(0)
    expect(providers).toHaveLength(1)
  })

  it('loads a verify-change body followed by the adapter note', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const provider = providers[0]
    const candidate = (await provider?.list())?.find((entry) => entry.name === 'verify-change')
    expect(provider).toBeDefined()
    expect(candidate).toBeDefined()
    if (provider === undefined || candidate === undefined) return

    const definition = await provider.get(candidate, {})
    expect(definition?.name).toBe('verify-change')
    expect(definition?.content.startsWith(verifyAsset)).toBe(true)
    expect(definition?.content).toContain('first-party guidance adapted for this Harness')
    expect(definition?.content).toContain('fallback contract')
  })

  it('does not ship the removed rationale, budget, or interface-design skills', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const provider = providers[0]
    if (provider === undefined) return
    const listed = ((await provider.list()) ?? []).map((candidate) => candidate.name)
    for (const name of ['working-principles', 'instruction-budget', 'interface-design']) {
      expect(listed).not.toContain(name)
      const definition = await provider.get(
        {
          name,
          description: '',
          invocation: { modelInvocable: true, userInvocable: true },
          provider: 'x',
          source: 'bundled',
          rank: 600,
        },
        {},
      )
      expect(definition).toBeUndefined()
    }
    expect(existsSync(join(assetsDir, 'working-principles', 'SKILL.md'))).toBe(false)
    expect(existsSync(join(assetsDir, 'instruction-budget'))).toBe(false)
    expect(existsSync(join(assetsDir, 'interface-design'))).toBe(false)
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
      files: string[]
    }
    expect(manifest.files).toContain('assets/working-principles/contract.md')
    expect(manifest.files).toContain('assets/verify-change/SKILL.md')
    for (const removed of [
      'assets/working-principles/SKILL.md',
      'assets/instruction-budget/SKILL.md',
      'assets/interface-design/SKILL.md',
      'assets/interface-design/references/ui.md',
      'assets/interface-design/references/cli.md',
      'assets/interface-design/references/api.md',
      'assets/interface-design/references/agent-tools.md',
      'assets/interface-design/references/sources.md',
    ]) {
      expect(manifest.files).not.toContain(removed)
    }
  })

  it('returns nothing for an unknown name', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const provider = providers[0]
    if (provider === undefined) return
    const definition = await provider.get(
      {
        name: 'other',
        description: '',
        invocation: { modelInvocable: true, userInvocable: true },
        provider: 'x',
        source: 'bundled',
        rank: 600,
      },
      {},
    )
    expect(definition).toBeUndefined()
  })

  it('never touches the network while listing or loading', async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error('network disabled for this test')
    })
    vi.stubGlobal('fetch', fetchSpy)
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const provider = providers[0]
    for (const candidate of (await provider?.list()) ?? []) await provider?.get(candidate, {})
    expect(fetchSpy).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
