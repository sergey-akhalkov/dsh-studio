import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// Any registration-time `gh` spawn would land here and fail the idle test.
const spawned = vi.hoisted(() => [] as string[])
vi.mock('node:child_process', () => ({
  spawnSync: (command: unknown) => {
    spawned.push(String(command))
    throw new Error(`registration must not spawn ${String(command)}`)
  },
}))

// Installed before the first dynamic import below, so a module-level network
// call is caught even on the first load.
const fetchMock = vi.fn(() => {
  throw new Error('the session-retro plugin must not use the network')
})
beforeAll(() => {
  vi.stubGlobal('fetch', fetchMock)
})
afterAll(() => {
  vi.unstubAllGlobals()
})

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const skillAsset = readFileSync(join(packageDir, 'assets', 'session-retro', 'SKILL.md'), 'utf8')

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

interface ToolShape {
  name: string
  description: string
  parameters: {
    type?: string
    properties?: Record<string, unknown>
    required?: string[]
    additionalProperties?: unknown
  }
  output: {
    render: (args: unknown, value: unknown) => Array<{ type: string; text: string }>
  }
  execute: (args: unknown, exec: unknown) => Promise<unknown>
}

interface FakeContext {
  skills: { registerProvider: (create: () => SkillProviderShape) => void }
  tools: { register: (definition: ToolShape) => void }
  readonly sessionQueryReads: number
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

function createContext(): {
  ctx: FakeContext
  providers: SkillProviderShape[]
  tools: ToolShape[]
} {
  const providers: SkillProviderShape[] = []
  const tools: ToolShape[] = []
  let reads = 0
  const ctx = {
    skills: {
      registerProvider(create: () => SkillProviderShape): void {
        providers.push(create())
      },
    },
    tools: {
      register(definition: ToolShape): void {
        tools.push(definition)
      },
    },
    // Reading the service at registration would prove any evidence access; the
    // tool resolves it lazily on execution instead.
    get sessionQuery(): never {
      reads += 1
      throw new Error('sessionQuery must not be read during registration')
    },
    get sessionQueryReads(): number {
      return reads
    },
  }
  return { ctx, providers, tools }
}

/** Read `description` from the asset frontmatter as one collapsed line. */
function frontmatterDescription(asset: string): string {
  const block = /^---\n([\s\S]*?)\n---\n/u.exec(asset)?.[1] ?? ''
  const raw = /^description:\s*>\s*\n([\s\S]*)$/mu.exec(block)?.[1] ?? ''
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(' ')
}

const collapse = (text: string): string => text.split(/\s+/).filter(Boolean).join(' ')

/** The adapter note the provider appends after the asset body; pinned on purpose. */
const ADAPTER_NOTE = [
  '',
  '',
  '---',
  '',
  'DeepSeek Harness adapter: this skill ships inside @dsh-studio/plugin-session-retro as first-party guidance for this Harness; it is not pinned upstream text. It runs `gh`, the `openspec` CLI, and the bundled `session_retro_publish` publisher tool; no repository-local script is required.',
].join('\n')

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'session-retro-provider-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

describe('session-retro plugin', () => {
  it('exports the package identity and injects the declared services', async () => {
    const plugin = await loadPlugin()
    expect(plugin.name).toBe('@dsh-studio/plugin-session-retro')
    expect(plugin.inject).toEqual(['sessionQuery', 'skills', 'tools'])
  })

  it('lists one candidate at the bundled rank with its own asset directory', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)

    expect(providers).toHaveLength(1)
    const provider = providers[0]
    expect(provider?.name).toBe('dsh-studio-session-retro')
    const candidates = await provider?.list()
    expect(candidates).toHaveLength(1)
    expect(candidates?.[0]).toMatchObject({
      name: 'session-retro',
      provider: 'dsh-studio-session-retro',
      source: 'bundled',
      rank: 600,
      invocation: { modelInvocable: true, userInvocable: true },
      resourceBase: { kind: 'directory' },
    })
    expect(candidates?.[0]?.resourceBase?.path.replaceAll('\\', '/')).toMatch(
      /assets\/session-retro$/u,
    )
    expect(String(candidates?.[0]?.locator).replaceAll('\\', '/')).toMatch(
      /assets\/session-retro\/SKILL\.md$/u,
    )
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
    expect(definition?.name).toBe('session-retro')
    expect(definition).toMatchObject({ invocation: { modelInvocable: true, userInvocable: true } })
    expect(definition?.content.startsWith(skillAsset)).toBe(true)
    // Exactly the body plus the adapter note: dropping or appending anything fails here.
    expect(definition?.content.slice(skillAsset.length)).toBe(ADAPTER_NOTE)
  })

  it('returns nothing for a name it does not ship', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const provider = providers[0]
    if (provider === undefined) return
    const definition = await provider.get(
      { name: 'other', description: '', provider: 'x', source: 'bundled', rank: 600 },
      {},
    )
    expect(definition).toBeUndefined()
  })

  it('registers both published tools with the documented schemas', async () => {
    const plugin = await loadPlugin()
    const { ctx, tools } = createContext()
    plugin.apply(ctx)

    expect(tools.map((tool) => tool.name)).toEqual([
      'session_retro_evidence',
      'session_retro_publish',
    ])
    const evidence = tools[0]
    expect(evidence?.name).toBe('session_retro_evidence')
    expect(evidence?.parameters).toMatchObject({
      type: 'object',
      additionalProperties: false,
    })
    expect(Object.keys(evidence?.parameters.properties ?? {}).sort()).toEqual([
      'processed',
      'root',
      'since',
      'until',
    ])
    expect(evidence?.parameters.required).toBeUndefined()
    expect(evidence?.description).toContain('Never returns a transcript')
    expect(String(evidence?.description)).toContain('session coverage')

    const publisher = tools[1]
    expect(publisher?.name).toBe('session_retro_publish')
    expect(publisher?.parameters).toMatchObject({
      type: 'object',
      required: ['action'],
      additionalProperties: false,
    })
    expect(Object.keys(publisher?.parameters.properties ?? {}).sort()).toEqual([
      'action',
      'plan',
      'root',
    ])
    expect(publisher?.description).toContain('bundled session-retrospective publisher')
    // The row ships the publisher with the skill: no repository script is named.
    expect(publisher?.description).not.toContain('scripts/session-retro.ts')
  })

  it('refuses an automatic publication when the app installation token cannot be obtained', async () => {
    const plugin = await loadPlugin()
    const { ctx, tools } = createContext()
    plugin.apply(ctx)
    const publisher = tools[1]
    if (publisher === undefined) throw new Error('the publisher tool is not registered')
    const root = await tempRepo()
    await expect(
      publisher.execute(
        {
          action: 'publish',
          root,
          plan: JSON.stringify({ window: { from: null, to: '2026-12-08T00:00:00.000Z' } }),
        },
        { agent: { session: { header: { cwd: root } } } },
      ),
    ).rejects.toThrow(/GitHub App installation token could not be obtained/u)
    // The refusal happens before any child process or network call.
    expect(spawned).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reads no evidence, spawns no gh, and uses no network during registration', async () => {
    const plugin = await loadPlugin()
    const { ctx } = createContext()
    plugin.apply(ctx)
    expect(ctx.sessionQueryReads).toBe(0)
    expect(spawned).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reads evidence only when the tool executes', async () => {
    const plugin = await loadPlugin()
    const { ctx, tools } = createContext()
    plugin.apply(ctx)
    const tool = tools[0]
    if (tool === undefined) return
    const root = await tempRepo()
    const query = {
      listSessions: async () => [],
      listEvents: async () => [],
      readSession: async () => {
        throw new Error('no snapshots')
      },
    }
    // The real service is replaced for this execution only; registration kept
    // the lazy lookup, which is what this case proves.
    Object.defineProperty(ctx, 'sessionQuery', { value: query, configurable: true })
    const result = (await tool.execute(
      { until: '2026-12-08T00:00:00.000Z' },
      { agent: { session: { header: { cwd: root } } } },
    )) as { digest: string; processed: string }
    const digest = JSON.parse(result.digest) as {
      window: { to: string }
      coverage: unknown[]
      sessions: { examined: number }
      processed?: unknown
    }
    expect(digest.window.to).toBe('2026-12-08T00:00:00.000Z')
    expect(digest.coverage).toHaveLength(4)
    expect(digest.sessions.examined).toBe(0)
    // Positions stay out of the digest and out of the rendered model text.
    expect(digest.processed).toBeUndefined()
    expect(JSON.parse(result.processed)).toEqual({})
  })

  it('renders only the bounded digest and stores 557 positions privately', async () => {
    const plugin = await loadPlugin()
    const { ctx, tools } = createContext()
    plugin.apply(ctx)
    const tool = tools[0]
    if (tool === undefined) return
    const root = await tempRepo()
    const until = '2026-12-08T00:00:00.000Z'
    const cutoff = Date.parse(until)
    const hour = 60 * 60 * 1000
    // The design's scale: 557 retained sessions with UUID-shaped ids.
    const ids = Array.from({ length: 557 }, () => `session-${randomUUID()}`)
    const headers = new Map(
      ids.map((id) => [id, { version: 4, id, cwd: root, createdAt: cutoff - 2 * 24 * hour }]),
    )
    const eventsOf = (id: string) => [
      {
        sessionId: id,
        seq: 1,
        type: 'user/message',
        time: cutoff - 2 * hour,
        surface: 'current',
        data: {
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'A repeated owner correction about avoidable rework.' }],
        },
      },
      {
        sessionId: id,
        seq: 2,
        type: 'turn/end',
        time: cutoff - hour,
        surface: 'current',
        data: { turn: 1, reason: { kind: 'completed' } },
      },
    ]
    const query = {
      listSessions: async () =>
        ids.map((id) => ({ header: headers.get(id), live: false, persisted: true })),
      listEvents: async (sessionId: unknown) => eventsOf(String(sessionId)),
      readSession: async (sessionId: unknown) => ({
        session: headers.get(String(sessionId)),
        inheritedEventCount: 0,
        events: eventsOf(String(sessionId)),
      }),
    }
    Object.defineProperty(ctx, 'sessionQuery', { value: query, configurable: true })
    const value = (await tool.execute(
      { until },
      { agent: { session: { header: { cwd: root } } } },
    )) as { digest: string; processed: string }
    const blocks = tool.output.render({}, value)
    // One block only: the 32 KiB digest. Positions never enter the model text.
    expect(blocks).toHaveLength(1)
    const renderedBytes = blocks.reduce(
      (total, block) => total + Buffer.byteLength(block.text, 'utf8'),
      0,
    )
    expect(renderedBytes).toBeLessThanOrEqual(32 * 1024)
    expect(blocks[0]?.text).not.toContain('"processed"')

    const positionsDirectory = join(root, '.dsh', 'session-retro')
    const positions = readdirSync(positionsDirectory).filter(
      (name) => name.startsWith('positions-') && name.endsWith('.json'),
    )
    expect(positions).toHaveLength(1)
    const stored = JSON.parse(
      readFileSync(join(positionsDirectory, positions[0] ?? ''), 'utf8'),
    ) as { from: string | null; to: string; processed: Record<string, number> }
    expect(stored.from).toBeNull()
    expect(stored.to).toBe(until)
    expect(Object.keys(stored.processed)).toHaveLength(557)
  })
})
