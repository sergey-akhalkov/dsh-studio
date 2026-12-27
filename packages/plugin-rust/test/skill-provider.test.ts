import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const skillAsset = readFileSync(join(packageDir, 'assets', 'rust', 'SKILL.md'), 'utf8')
const marketMeta = JSON.parse(readFileSync(join(packageDir, 'locale', 'en.json'), 'utf8')) as {
  meta: { title: string; description: string }
}

interface SkillCandidateShape {
  name: string
  description: string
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

interface FakeContext {
  skills: { registerProvider: (create: () => SkillProviderShape) => void }
}

interface PluginModule {
  name: string
  inject: string[]
  apply: (ctx: FakeContext) => void
}

async function loadPlugin(): Promise<PluginModule> {
  const file = join(packageDir, 'lib', 'index.js')
  if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
  return (await import(pathToFileURL(file).href)) as unknown as PluginModule
}

function createContext(): { ctx: FakeContext; providers: SkillProviderShape[] } {
  const providers: SkillProviderShape[] = []
  const ctx: FakeContext = {
    skills: {
      registerProvider(create: () => SkillProviderShape): void {
        providers.push(create())
      },
    },
  }
  return { ctx, providers }
}

/** Read `description` from the asset frontmatter as one collapsed line. */
function frontmatterDescription(asset: string): string {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(asset)?.[1] ?? ''
  const raw = /^description:\s*>\s*\n([\s\S]*)$/m.exec(block)?.[1] ?? ''
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(' ')
}

const collapse = (text: string): string => text.split(/\s+/).filter(Boolean).join(' ')

const expectedAdapterNote = [
  '',
  '',
  '---',
  '',
  'DeepSeek Harness adapter: this Rust playbook skill ships inside @dsh-studio/plugin-rust as first-party guidance adapted for this Harness; it is not pinned upstream text. Its detailed references are `references/cargo-workflows.md` and `references/std-replacements.md` in the same package.',
].join('\n')

describe('rust plugin', () => {
  it('exports the package identity and the injected service', async () => {
    const plugin = await loadPlugin()
    expect(plugin.name).toBe('@dsh-studio/plugin-rust')
    expect(plugin.inject).toEqual(['skills'])
  })

  it('lists the rust skill with the bundled rank and its own asset directory', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)

    expect(providers).toHaveLength(1)
    const provider = providers[0]
    expect(provider?.name).toBe('dsh-studio-rust')
    const candidate = (await provider?.list())?.[0]
    expect(candidate).toMatchObject({
      name: 'rust',
      provider: 'dsh-studio-rust',
      source: 'bundled',
      rank: 600,
      resourceBase: { kind: 'directory' },
    })
    expect(candidate?.resourceBase?.path.replaceAll('\\', '/')).toMatch(/assets\/rust$/)
    expect(String(candidate?.locator).replaceAll('\\', '/')).toMatch(/assets\/rust\/SKILL\.md$/)
  })

  it('keeps the catalog description identical to the asset frontmatter', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const candidate = (await providers[0]?.list())?.[0]
    expect(collapse(candidate?.description ?? '')).toBe(
      collapse(frontmatterDescription(skillAsset)),
    )
  })

  it('names the market card Rust playbook', () => {
    expect(marketMeta.meta.title).toBe('Rust playbook')
    expect(marketMeta.meta.description).toContain('Rust playbook')
  })

  it('keeps the playbook assets within their compact byte budget', () => {
    const assets = [
      ['SKILL.md', 9_500],
      ['references/cargo-workflows.md', 16_000],
      ['references/std-replacements.md', 9_000],
    ] as const
    let total = 0
    for (const [relativePath, ceiling] of assets) {
      const bytes = readFileSync(join(packageDir, 'assets', 'rust', relativePath)).length
      expect(bytes, relativePath).toBeLessThanOrEqual(ceiling)
      total += bytes
    }
    expect(total).toBeLessThanOrEqual(34_500)
  })

  it('loads the body followed exactly by the adapter note', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const provider = providers[0]
    const candidate = (await provider?.list())?.[0]
    expect(provider).toBeDefined()
    expect(candidate).toBeDefined()
    if (provider === undefined || candidate === undefined) return

    const definition = await provider.get(candidate, {})
    expect(definition?.name).toBe('rust')
    expect(definition?.content).toBe(`${skillAsset}${expectedAdapterNote}`)
  })

  it('returns nothing for a name it does not ship', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const provider = providers[0]
    if (provider === undefined) return
    const definition = await provider.get(
      {
        name: 'other',
        description: '',
        provider: 'x',
        source: 'bundled',
        rank: 600,
      },
      {},
    )
    expect(definition).toBeUndefined()
  })
})
