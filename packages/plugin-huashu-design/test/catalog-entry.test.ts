import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'

/**
 * The adapter shadows the upstream Chinese catalog entry with an English one.
 * The upstream body is read from the installed package, so the positive path
 * runs against a throwaway directory shaped like that package and a throwaway
 * profile that carries it under `node_modules`.
 */

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const CJK = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/u

const fixture = mkdtempSync(join(tmpdir(), 'huashu-design-adapter-'))
writeFileSync(
  join(fixture, 'package.json'),
  JSON.stringify({ name: 'huashu-design', version: '0.0.0-fixture' }),
)
const upstreamBody =
  '---\r\nname: huashu-design\r\ndescription: 花叔Design——用HTML做高保真原型\r\n---\r\n\r\n# 花叔Design\r\n\r\n正文。\r\n'
writeFileSync(join(fixture, 'SKILL.md'), upstreamBody)

const homeFixture = mkdtempSync(join(tmpdir(), 'huashu-design-home-'))
const profileFixture = join(homeFixture, 'profiles', 'probe')
const installed = join(profileFixture, 'node_modules', 'huashu-design')
mkdirSync(installed, { recursive: true })
writeFileSync(
  join(installed, 'package.json'),
  JSON.stringify({ name: 'huashu-design', version: '0.0.0-fixture' }),
)
writeFileSync(join(installed, 'SKILL.md'), upstreamBody)

afterAll(() => {
  rmSync(fixture, { recursive: true, force: true })
  rmSync(homeFixture, { recursive: true, force: true })
})

interface Invocation {
  modelInvocable: boolean
  userInvocable: boolean
}

interface Candidate {
  name: string
  description: string
  invocation: Invocation
  provider: string
  source: string
  rank: number
  resourceBase?: { kind: string; path: string }
  locator?: unknown
}

interface Definition {
  name: string
  description: string
  content: string
  resourceBase?: { kind: string; path: string }
}

interface PromptSection {
  name: string
  order: number
  text: string
  interpolate: boolean
}

interface Provider {
  name: string
  list: () => Promise<Candidate[]>
  get: (candidate: Candidate, options: { signal?: AbortSignal }) => Promise<Definition | undefined>
}

interface FakeContext {
  skills: { registerProvider: (create: () => Provider) => void }
  systemPrompt: { section: (section: PromptSection) => void }
}

interface PluginModule {
  name: string
  inject: string[]
  DESCRIPTION: string
  ADAPTER_NOTE: string
  INTERFACE_CONTRACT: string
  stripFrontmatter: (text: string) => string
  createSkillProvider: (directory: string) => Provider
  resolveUpstreamDirectory: (env?: NodeJS.ProcessEnv) => string | undefined
  apply: (ctx: FakeContext, config?: { alwaysOn?: boolean }) => void
}

async function loadPlugin(): Promise<PluginModule> {
  const file = join(packageDir, 'lib', 'index.js')
  if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
  return (await import(pathToFileURL(file).href)) as unknown as PluginModule
}

function createContext(): { ctx: FakeContext; providers: Provider[]; sections: PromptSection[] } {
  const providers: Provider[] = []
  const sections: PromptSection[] = []
  const ctx: FakeContext = {
    skills: { registerProvider: (create) => void providers.push(create()) },
    systemPrompt: { section: (section) => void sections.push(section) },
  }
  return { ctx, providers, sections }
}

/** The checkout has no upstream package and no profile anchor of its own. */
function withoutProfileEnv(): NodeJS.ProcessEnv {
  return { ...process.env, DSH_PROFILE_DIR: '', DSH_HOME: '', DSH_PROFILE: '' }
}

describe('huashu-design English catalog adapter', () => {
  it('exports the package identity and the injected services', async () => {
    const plugin = await loadPlugin()
    expect(plugin.name).toBe('@dsh-studio/plugin-huashu-design')
    expect(plugin.inject).toEqual(['skills', 'systemPrompt'])
  })

  it('describes the skill in English, not in the upstream Chinese copy', async () => {
    const plugin = await loadPlugin()
    expect(CJK.test(plugin.DESCRIPTION)).toBe(false)
    expect(plugin.DESCRIPTION).toContain('three directions')
    expect(plugin.DESCRIPTION).toContain('UI mockup')
    expect(plugin.DESCRIPTION).toContain('App Store')
    expect(plugin.DESCRIPTION).toContain('interface contract')
    expect(plugin.DESCRIPTION).toContain('any interface work')
    expect(plugin.DESCRIPTION).toContain('at least three complete variants')
    expect(plugin.DESCRIPTION).toContain("Don't Make Me Think")
    expect(plugin.DESCRIPTION).toContain('pixel-perfect product consistency')
  })

  it('describes the interface contract and always-on rule in package metadata', () => {
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
      description: string
    }
    const locale = JSON.parse(readFileSync(join(packageDir, 'locale', 'en.json'), 'utf8')) as {
      meta: { description: string }
    }
    for (const description of [manifest.description, locale.meta.description]) {
      expect(description).toContain('huashu-design 3.5.0')
      expect(description).toContain('interface contract')
      expect(description).toContain('always-on')
      expect(description).toContain('alwaysOn: false')
    }
  })

  it('lists nothing while the profile has no upstream package', async () => {
    const plugin = await loadPlugin()
    vi.stubEnv('DSH_PROFILE_DIR', '')
    vi.stubEnv('DSH_HOME', '')
    vi.stubEnv('DSH_PROFILE', '')
    try {
      expect(plugin.resolveUpstreamDirectory()).toBeUndefined()
      const { ctx, providers, sections } = createContext()
      plugin.apply(ctx)
      expect(providers).toHaveLength(1)
      expect(await providers[0]?.list()).toEqual([])
      expect(sections).toHaveLength(1)
      expect(sections[0]).toMatchObject({
        name: 'dsh-studio:huashu-design',
        order: 150,
        interpolate: false,
      })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('registers the bounded interface rule by default and honors alwaysOn: false', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers, sections } = createContext()
    plugin.apply(ctx)
    expect(providers).toHaveLength(1)
    expect(sections).toHaveLength(1)
    expect(sections[0]).toMatchObject({
      name: 'dsh-studio:huashu-design',
      order: 150,
      interpolate: false,
    })
    const rule = sections[0]?.text ?? ''
    const bytes = Buffer.byteLength(rule, 'utf8')
    expect(bytes).toBeLessThanOrEqual(800)
    expect(Math.ceil(bytes / 4)).toBeLessThanOrEqual(200)
    expect(rule).toContain("Don't Make Me Think")
    expect(rule).toContain('at least three complete')
    expect(rule).toContain('journey variants')
    expect(rule).toContain('chosen by the user')
    expect(rule).toContain('before implementation')
    expect(rule).toContain('aligned and consistent')
    expect(rule).toContain('fix visible defects')
    expect(rule).toContain('huashu-design')
    expect(rule).toContain('stop interface rules')

    const optedOut = createContext()
    plugin.apply(optedOut.ctx, { alwaysOn: false })
    expect(optedOut.providers).toHaveLength(1)
    expect(optedOut.sections).toHaveLength(0)
  })

  it('keeps the catalog usable when the prompt service is absent', async () => {
    const plugin = await loadPlugin()
    const providers: Provider[] = []
    const ctx = {
      skills: { registerProvider: (create: () => Provider) => void providers.push(create()) },
    } as unknown as FakeContext
    expect(() => plugin.apply(ctx)).not.toThrow()
    expect(providers).toHaveLength(1)
  })

  it('finds the package from the profile directory when the setup was linked', async () => {
    const plugin = await loadPlugin()
    expect(plugin.resolveUpstreamDirectory(withoutProfileEnv())).toBeUndefined()
    expect(plugin.resolveUpstreamDirectory({ DSH_PROFILE_DIR: profileFixture })).toBe(installed)
    expect(plugin.resolveUpstreamDirectory({ DSH_HOME: homeFixture, DSH_PROFILE: 'probe' })).toBe(
      installed,
    )
  })

  it('shadows the bundled catalog entry without outranking a user skill', async () => {
    const plugin = await loadPlugin()
    const provider = plugin.createSkillProvider(fixture)
    const candidates = await provider.list()
    expect(candidates).toHaveLength(1)
    const candidate = candidates[0]
    expect(candidate).toMatchObject({
      name: 'huashu-design',
      description: plugin.DESCRIPTION,
      invocation: { modelInvocable: true, userInvocable: true },
      provider: 'dsh-studio-huashu-design',
      source: 'bundled',
    })
    // A user skill ranks 500, the upstream bundled root ranks 600.
    expect(candidate?.rank).toBeGreaterThan(500)
    expect(candidate?.rank).toBeLessThan(600)
    expect(candidate?.resourceBase?.path.replaceAll('\\', '/')).toBe(fixture.replaceAll('\\', '/'))
    expect(String(candidate?.locator).replaceAll('\\', '/')).toMatch(/SKILL\.md$/u)
  })

  it('loads upstream bytes first, then the directive, then the DSH interface contract', async () => {
    const plugin = await loadPlugin()
    const provider = plugin.createSkillProvider(fixture)
    const candidate = (await provider.list())[0]
    if (candidate === undefined) throw new Error('no candidate')
    const definition = await provider.get(candidate, {})
    // Spelled out rather than read from the module, so removing the directive
    // or emptying it fails here instead of agreeing with itself.
    const expectedDirective = [
      '',
      '',
      '---',
      '',
      "DeepSeek Harness adapter: the upstream instruction in this skill is written in Chinese and remains the authority for the work. Talk to the user in the user's own language, and write the deliverable's own copy in English unless the user asks for another language. Relative paths in the instruction resolve against this skill's base directory, which holds the upstream `references/`, `assets/`, and `scripts/`.",
    ].join('\n')
    expect(plugin.ADAPTER_NOTE).toBe(expectedDirective)
    expect(definition?.content.startsWith('\r\n# 花叔Design')).toBe(true)
    expect(definition?.content).not.toContain('花叔Design——用HTML做高保真原型')
    expect(definition?.content).toBe(
      `\r\n# 花叔Design\r\n\r\n正文。\r\n${expectedDirective}${plugin.INTERFACE_CONTRACT}`,
    )
    expect(definition?.content.endsWith(plugin.INTERFACE_CONTRACT)).toBe(true)
    expect(definition?.content).toContain('正文。')
    expect(expectedDirective).toContain('written in Chinese')
    expect(expectedDirective).toContain("user's own language")
    expect(expectedDirective).toContain('copy in English')
    expect(plugin.INTERFACE_CONTRACT.startsWith('\n\n---\n\n## DSH interface contract')).toBe(true)
    expect(plugin.INTERFACE_CONTRACT).toContain('One journey first')
    expect(plugin.INTERFACE_CONTRACT).toContain('At least three complete prototypes')
    expect(plugin.INTERFACE_CONTRACT).toContain('journey variants')
    expect(plugin.INTERFACE_CONTRACT).toContain('same user story')
    expect(plugin.INTERFACE_CONTRACT).toContain('User selection is mandatory')
    expect(plugin.INTERFACE_CONTRACT).toContain('before implementation')
    expect(plugin.INTERFACE_CONTRACT).toContain("Don't Make Me Think")
    expect(plugin.INTERFACE_CONTRACT).toContain('Pixel perfect means product consistency')
    expect(plugin.INTERFACE_CONTRACT).toContain('Inspect in use and repair before shipping')
    expect(plugin.INTERFACE_CONTRACT).toContain('Do not hide rough steps')
    expect(plugin.INTERFACE_CONTRACT).toContain(
      'at most one bounded script-free illustrative embed',
    )
    expect(plugin.INTERFACE_CONTRACT).toContain('never reduces the three standalone prototypes')
  })

  it('resolves the base directory to the installed package so relative paths work', async () => {
    const plugin = await loadPlugin()
    const provider = plugin.createSkillProvider(fixture)
    const definition = await provider.get((await provider.list())[0] as Candidate, {})
    expect(definition?.resourceBase).toEqual({
      kind: 'directory',
      path: fixture.replaceAll('\\', '/'),
    })
  })

  it('leaves a body that carries no frontmatter untouched', async () => {
    const plugin = await loadPlugin()
    expect(plugin.stripFrontmatter('# body\n')).toBe('# body\n')
    expect(plugin.stripFrontmatter(upstreamBody)).toBe('\r\n# 花叔Design\r\n\r\n正文。\r\n')
  })

  it('reads no network while listing or loading', async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error('network disabled for this test')
    })
    vi.stubGlobal('fetch', fetchSpy)
    const plugin = await loadPlugin()
    const provider = plugin.createSkillProvider(fixture)
    const candidate = (await provider.list())[0]
    if (candidate !== undefined) await provider.get(candidate, {})
    expect(fetchSpy).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
