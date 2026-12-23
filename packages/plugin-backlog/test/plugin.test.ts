import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// Any registration-time spawn would land here and fail this suite.
const spawned = vi.hoisted(() => [] as string[])
vi.mock('node:child_process', () => {
  const refuse = (command: unknown): never => {
    spawned.push(String(command))
    throw new Error(`registration must not spawn ${String(command)}`)
  }
  return { execFile: refuse, spawn: refuse }
})

// Installed before the first dynamic import below, so a module-level network
// call is caught even on the first load.
const fetchMock = vi.fn(() => {
  throw new Error('the backlog plugin must not use the network at registration')
})
beforeAll(() => {
  vi.stubGlobal('fetch', fetchMock)
})
afterAll(() => {
  vi.unstubAllGlobals()
})

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const skillAsset = readFileSync(join(packageDir, 'assets', 'backlog', 'SKILL.md'), 'utf8')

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

interface PluginModule {
  name: string
  inject: string[]
  apply: (ctx: unknown) => void
}

async function loadPlugin(): Promise<PluginModule> {
  const file = join(packageDir, 'lib', 'index.js')
  if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
  return (await import(pathToFileURL(file).href)) as unknown as PluginModule
}

interface ToolDefinitionShape {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: { render: (args: unknown, value: unknown) => Array<{ type: string; text: string }> }
  execute: (args: unknown, exec: unknown) => Promise<unknown>
}

function createContext(services: Record<string, unknown> = {}): {
  ctx: Record<string, unknown>
  providers: SkillProviderShape[]
  tools: ToolDefinitionShape[]
} {
  const providers: SkillProviderShape[] = []
  const tools: ToolDefinitionShape[] = []
  const credentials = { readRecord: () => Promise.resolve(undefined) }
  const ctx = {
    credentials,
    skills: {
      registerProvider(create: () => SkillProviderShape): void {
        providers.push(create())
      },
    },
    tools: {
      register(tool: ToolDefinitionShape): () => void {
        tools.push(tool)
        return () => undefined
      },
      get: () => undefined,
    },
    get: (service: string) => (service === 'credentials' ? credentials : services[service]),
  }
  return { ctx, providers, tools }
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

describe('backlog plugin', () => {
  it('exports the package identity and the injected services', async () => {
    const plugin = await loadPlugin()
    expect(plugin.name).toBe('@dsh-studio/plugin-backlog')
    expect(plugin.inject).toEqual(['credentials', 'skills', 'tools'])
  })

  it('registers the sixteen Host tools without spawning or using the network', async () => {
    const plugin = await loadPlugin()
    const { ctx, tools } = createContext()
    plugin.apply(ctx)
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'backlog_admin',
      'backlog_board',
      'backlog_claim',
      'backlog_config',
      'backlog_dependency',
      'backlog_implementation',
      'backlog_issue',
      'backlog_lock',
      'backlog_monitor',
      'backlog_proposal',
      'backlog_publish',
      'backlog_release',
      'performance_evidence',
      'performance_window',
      'tokenomics_evidence',
      'tokenomics_window',
    ])
    for (const tool of tools) {
      expect(tool.description).not.toBe('')
      expect(typeof tool.execute).toBe('function')
      const rendered = tool.output.render({}, { action: 'unchanged', fingerprint: 'abc' })
      expect(rendered[0]?.type).toBe('text')
      expect(rendered[0]?.text).not.toBe('')
    }
    expect(spawned).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not create, edit, or list scheduled tasks while registering', async () => {
    const plugin = await loadPlugin()
    const calls: string[] = []
    const schedule = {
      create: () => {
        calls.push('create')
        return Promise.reject(new Error('registration must not create a task'))
      },
      list: () => {
        calls.push('list')
        return Promise.resolve({ items: [], total: 0 })
      },
      edit: () => {
        calls.push('edit')
        return Promise.resolve(undefined)
      },
    }
    const { ctx } = createContext({ schedule })
    plugin.apply(ctx)
    await Promise.resolve()
    expect(calls).toEqual([])
  })

  it('lists the backlog skill with the bundled rank and its own asset directory', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)

    expect(providers).toHaveLength(1)
    const provider = providers[0]
    expect(provider?.name).toBe('dsh-studio-backlog')
    const candidates = (await provider?.list()) ?? []
    expect(candidates).toHaveLength(11)
    const candidate = candidates[0]
    expect(candidate).toMatchObject({
      name: 'backlog',
      provider: 'dsh-studio-backlog',
      source: 'bundled',
      rank: 600,
      resourceBase: { kind: 'directory' },
    })
    expect(candidate?.resourceBase?.path.replaceAll('\\', '/')).toMatch(/assets\/backlog$/)
  })

  it('ships each job skill with its own asset directory and frontmatter text', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const candidates = (await providers[0]?.list()) ?? []
    expect(candidates.map((entry) => entry.name)).toEqual([
      'backlog',
      'backlog-proposal',
      'backlog-exploratory',
      'backlog-refactoring',
      'backlog-retro',
      'backlog-performance-tuning',
      'backlog-tokenomics',
      'backlog-implementation',
      'backlog-monitor',
      'backlog-dependency-update',
      'backlog-release',
    ])
    for (const candidate of candidates) {
      const asset = readFileSync(join(packageDir, 'assets', candidate.name, 'SKILL.md'), 'utf8')
      expect(collapse(candidate.description)).toBe(collapse(frontmatterDescription(asset)))
      expect(candidate.resourceBase?.path.replaceAll('\\', '/')).toMatch(
        new RegExp(`assets/${candidate.name}$`, 'u'),
      )
      expect(String(candidate.locator).replaceAll('\\', '/')).toMatch(
        new RegExp(`assets/${candidate.name}/SKILL\\.md$`, 'u'),
      )
    }
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
      files?: string[]
    }
    expect(manifest.files).toContain('assets/backlog-release/SKILL.md')
    expect(manifest.files).toContain('assets/backlog-tokenomics/SKILL.md')
    expect(manifest.files).toContain('assets/backlog-dependency-update/SKILL.md')
    expect(
      existsSync(
        join(
          packageDir,
          '..',
          'setup',
          'node_modules',
          '@dsh-studio',
          'plugin-backlog',
          'assets',
          'backlog-release',
          'SKILL.md',
        ),
      ),
    ).toBe(true)
    expect(
      existsSync(
        join(
          packageDir,
          '..',
          'setup',
          'node_modules',
          '@dsh-studio',
          'plugin-backlog',
          'assets',
          'backlog-tokenomics',
          'SKILL.md',
        ),
      ),
    ).toBe(true)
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
    expect(definition?.name).toBe('backlog')
    expect(definition?.content.startsWith(skillAsset)).toBe(true)
  })

  it('registers safely with missing or incompatible workflows service contracts', async () => {
    const plugin = await loadPlugin()
    const { ctx, tools } = createContext({
      workflowsReviewStatus: { summaries: 'not-a-function', integrationStatus: 42 },
      workflowsAutomationReceipt: { verify: () => undefined },
      workflowsMergeGate: { authorize: 'not-a-function' },
    })
    expect(() => plugin.apply(ctx)).not.toThrow()
    expect(tools.some((tool) => tool.name === 'backlog_monitor')).toBe(true)
    expect(tools.some((tool) => tool.name === 'backlog_implementation')).toBe(true)
  })

  it('refuses incompatible workflow services when registered tools call their adapters', async () => {
    const plugin = (await loadPlugin()) as PluginModule & {
      readonly reviewStatusService: (service: unknown) => Record<string, unknown> | undefined
      readonly automationReceiptService: (service: unknown) => Record<string, unknown> | undefined
      readonly mergeGateService: (service: unknown) => Record<string, unknown> | undefined
    }
    expect(plugin.reviewStatusService({ summaries: 'not-a-function' })).toBeUndefined()
    expect(plugin.automationReceiptService({ verify: () => undefined })).toBeUndefined()
    expect(plugin.mergeGateService({ authorize: 'not-a-function' })).toBeUndefined()

    const root = await mkdtemp(join(tmpdir(), 'backlog-plugin-'))
    try {
      await mkdir(join(root, '.dsh', 'backlog'), { recursive: true })
      await writeFile(
        join(root, '.dsh', 'backlog', 'tasks.json'),
        JSON.stringify({ checkout: root, jobs: {} }),
        'utf8',
      )
      const incompatible = createContext({
        workflowsReviewStatus: { summaries: 'not-a-function', integrationStatus: 42 },
        workflowsAutomationReceipt: { verify: () => undefined },
        workflowsMergeGate: { authorize: 'not-a-function' },
      })
      plugin.apply(incompatible.ctx)
      const implementation = incompatible.tools.find(
        (tool) => tool.name === 'backlog_implementation',
      )
      const exec = { agent: { session: { header: { cwd: root } } } }
      await expect(
        implementation?.execute({ action: 'status', change: 'auth' }, exec),
      ).rejects.toThrow(/workflows review status service is unavailable/u)
      await expect(
        implementation?.execute(
          { action: 'archive-prepare', change: 'auth', pullRequest: 5, runId: 'run-1' },
          exec,
        ),
      ).rejects.toThrow(/workflows automation receipt service is unavailable/u)
      expect(fetchMock).not.toHaveBeenCalled()
      expect(spawned).toEqual([])

      const seen: unknown[][] = []
      const workflowsReviewStatus = {
        summaries: async () => ({}),
        integrationStatus: async (workspace: string, change: string) => {
          seen.push([workspace, change])
          return {
            readiness: { ready: true, state: 'ready', detail: '', remedy: '' },
            state: 'ready',
          }
        },
      }
      const bound = plugin.reviewStatusService(workflowsReviewStatus)
      expect(bound).toBeDefined()
      if (bound === undefined) throw new Error('compatible review status service was rejected')
      await (bound.integrationStatus as (workspace: string, change: string) => Promise<unknown>)(
        '/separate/change-workspace',
        'auth',
      )
      expect(seen).toEqual([['/separate/change-workspace', 'auth']])

      const malformed = plugin.reviewStatusService({
        summaries: async () => ({}),
        integrationPass: async () => 'false',
        integrationStatus: async () => ({
          readiness: { ready: 'false', state: 'incomplete', detail: '', remedy: '' },
          state: 'incomplete',
        }),
      })
      expect(malformed).toBeDefined()
      if (malformed === undefined) throw new Error('the incompatible adapter was not bound')
      await expect(
        (malformed.integrationPass as (workspace: string, change: string) => Promise<unknown>)(
          '/w',
          'auth',
        ),
      ).rejects.toThrow(/integrationPass response is incompatible/u)
      await expect(
        (malformed.integrationStatus as (workspace: string, change: string) => Promise<unknown>)(
          '/w',
          'auth',
        ),
      ).rejects.toThrow(/integrationStatus response is incompatible/u)

      const contradictory = plugin.reviewStatusService({
        summaries: async () => ({}),
        integrationStatus: async () => ({
          readiness: { ready: true, state: 'incomplete', detail: 'task is live', remedy: 'wait' },
          state: 'ready',
        }),
      })
      expect(contradictory).toBeDefined()
      if (contradictory === undefined) throw new Error('the contradictory adapter was not bound')
      await expect(
        (
          contradictory.integrationStatus as (workspace: string, change: string) => Promise<unknown>
        )('/w', 'auth'),
      ).rejects.toThrow(/readiness\.ready is true only when readiness\.state is "ready"/u)

      const unknownState = plugin.reviewStatusService({
        summaries: async () => ({}),
        integrationStatus: async () => ({
          readiness: { ready: false, state: 'pending', detail: '', remedy: '' },
          state: 'ready',
        }),
      })
      expect(unknownState).toBeDefined()
      if (unknownState === undefined) throw new Error('the unknown-state adapter was not bound')
      await expect(
        (unknownState.integrationStatus as (workspace: string, change: string) => Promise<unknown>)(
          '/w',
          'auth',
        ),
      ).rejects.toThrow(/readiness\.state must be/u)
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    }
  })
})
