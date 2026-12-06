import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const asset = readFileSync(join(packageDir, 'assets', 'guidance', 'change-delegation.md'), 'utf8')
const lock = JSON.parse(readFileSync(join(packageDir, 'openspec.lock.json'), 'utf8')) as {
  skills: Array<{ name: string }>
}

interface SectionShape {
  name: string
  order: number
  text: string
  interpolate?: boolean
}

interface CandidateShape {
  name: string
}

interface RouteShape {
  path: string
}

interface FakeContext {
  skills: { registerProvider: (create: () => Provider) => void }
  systemPrompt: { section: (section: SectionShape) => void }
  connection: { fetch: { register: (route: RouteShape) => () => void } }
  agents: { get: (id: string) => { session: unknown } | undefined }
  workingDirectory: { get: (session: unknown) => string }
  effect: (callback: () => (() => void) | undefined) => () => void
  inject: (names: readonly string[], callback: (ctx: FakeContext) => void) => void
  get: (name: string) => unknown
}

interface Provider {
  list: () => Promise<CandidateShape[]>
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

interface ContextHarness {
  ctx: FakeContext
  sections: SectionShape[]
  providers: Provider[]
  routes: RouteShape[]
}

function createContext(): ContextHarness {
  const sections: SectionShape[] = []
  const providers: Provider[] = []
  const routes: RouteShape[] = []
  const connection = {
    fetch: {
      register(route: RouteShape): () => void {
        routes.push(route)
        return () => {}
      },
    },
  }
  const agents = { get: () => ({ session: {} }) }
  const workingDirectory = { get: () => '/workspace' }
  const ctx: FakeContext = {
    skills: {
      registerProvider(create: () => Provider): void {
        providers.push(create())
      },
    },
    systemPrompt: {
      section(section: SectionShape): void {
        sections.push(section)
      },
    },
    connection,
    agents,
    workingDirectory,
    effect(callback: () => (() => void) | undefined): () => void {
      return callback() ?? (() => {})
    },
    inject(): void {},
    get(name: string): unknown {
      if (name === 'connection') return connection
      if (name === 'agents') return agents
      if (name === 'workingDirectory') return workingDirectory
      return undefined
    },
  }
  return { ctx, sections, providers, routes }
}

describe('openspec change-delegation rule', () => {
  it('exports the package identity and both injected services', async () => {
    const plugin = await loadPlugin()
    expect(plugin.name).toBe('@dsh-studio/plugin-openspec')
    expect(plugin.inject).toEqual(['skills', 'systemPrompt'])
  })

  it('registers the literal asset as an always-on section at order 130', async () => {
    const plugin = await loadPlugin()
    const { ctx, sections, providers, routes } = createContext()
    plugin.apply(ctx)

    expect(sections).toHaveLength(1)
    expect(sections[0]).toMatchObject({
      name: 'dsh-studio:change-delegation',
      order: 130,
      text: asset,
      interpolate: false,
    })
    const candidates = (await providers[0]?.list()) ?? []
    expect(candidates).toHaveLength(6)
    expect(candidates.map((candidate) => candidate.name)).toEqual(
      lock.skills.map((skill) => skill.name),
    )
    expect(routes).toHaveLength(4)
  })

  it('skips only the section when alwaysOn is false', async () => {
    const plugin = await loadPlugin()
    const { ctx, sections, providers, routes } = createContext()
    plugin.apply(ctx, { alwaysOn: false })

    expect(sections).toHaveLength(0)
    const candidates = (await providers[0]?.list()) ?? []
    expect(candidates).toHaveLength(6)
    expect(routes.map((route) => route.path)).toEqual([
      '/api/plugins/dsh-studio-openspec/changes',
      '/api/plugins/dsh-studio-openspec/change',
      '/api/plugins/dsh-studio-openspec/specs',
      '/api/plugins/dsh-studio-openspec/archive',
    ])
  })
})
