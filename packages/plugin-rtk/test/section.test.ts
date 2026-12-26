import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const rulesAsset = readFileSync(join(packageDir, 'assets', 'rtk', 'rules.md'), 'utf8')

interface PromptSectionShape {
  name: string
  order: number
  text: string
  interpolate?: boolean
}

interface SkillProviderShape {
  name: string
}

interface FakeContext {
  skills: { registerProvider: (create: () => SkillProviderShape) => void }
  systemPrompt: { section: (section: PromptSectionShape) => void }
  on: (event: string, listener: (...args: never[]) => unknown) => () => void
  effect: (callback: () => () => void) => () => void
  logger: { warn: (message: string) => void }
}

interface PluginModule {
  name: string
  inject: string[]
  apply: (
    ctx: FakeContext,
    config?: {
      alwaysOn?: boolean
      autoInstall?: boolean
      compressOutput?: boolean
      cacheDir?: string
    },
  ) => void
}

async function loadPlugin(): Promise<PluginModule> {
  const file = join(packageDir, 'lib', 'index.js')
  if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
  return (await import(pathToFileURL(file).href)) as unknown as PluginModule
}

interface ContextHarness {
  ctx: FakeContext
  providers: SkillProviderShape[]
  sections: PromptSectionShape[]
  listeners: Map<string, (...args: never[]) => unknown>
}

function createContext(): ContextHarness {
  const providers: SkillProviderShape[] = []
  const sections: PromptSectionShape[] = []
  const listeners = new Map<string, (...args: never[]) => unknown>()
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
    },
    on(event, listener): () => void {
      listeners.set(event, listener)
      return () => listeners.delete(event)
    },
    effect(callback): () => void {
      return callback()
    },
    logger: { warn: () => {} },
  }
  return { ctx, providers, sections, listeners }
}

describe('rtk plugin registration', () => {
  it('exports the package identity and its injected services', async () => {
    const plugin = await loadPlugin()
    expect(plugin.name).toBe('@dsh-studio/plugin-rtk')
    expect(plugin.inject).toEqual(['skills', 'systemPrompt', 'tools'])
  })

  it('registers the legacy routing rule only when alwaysOn is explicitly enabled', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers, sections } = createContext()
    plugin.apply(ctx, { alwaysOn: true, autoInstall: false })

    expect(providers).toHaveLength(1)
    expect(sections).toHaveLength(1)
    const section = sections[0]
    expect(section?.name).toBe('dsh-studio:rtk')
    expect(section?.order).toBe(120)
    expect(section?.interpolate).toBe(false)
    expect(section?.text).toBe(rulesAsset)
    expect(section?.text).toContain('stop rtk routing')
    expect(section?.text).toContain('read`, `grep`, and `glob`')
    expect(section?.text).toContain('rtk git diff')
    expect(section?.text).toContain('rtk vitest')
    expect(section?.text).toContain('rtk tsc')
    expect(section?.text).toContain('MUST')
    expect(section?.text).toContain('subagents')
  })

  it('leaves the instruction out by default and keeps the skill', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers, sections, listeners } = createContext()
    plugin.apply(ctx, { autoInstall: false })

    expect(sections).toHaveLength(0)
    expect(providers).toHaveLength(1)
    expect(listeners.has('tools/post-execute')).toBe(true)
  })

  it('can disable the post-execute compressor without disabling the skill', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers, listeners } = createContext()
    plugin.apply(ctx, { autoInstall: false, compressOutput: false })

    expect(providers).toHaveLength(1)
    expect(listeners.has('tools/post-execute')).toBe(false)
  })

  it('passes an unchanged decision through the post-execute hook when no runtime is ready', async () => {
    const plugin = await loadPlugin()
    const { ctx, listeners } = createContext()
    plugin.apply(ctx, {
      autoInstall: false,
      cacheDir: join(tmpdir(), `dsh-rtk-missing-${process.pid}-${Date.now()}`),
    })
    const listener = listeners.get('tools/post-execute') as unknown as (
      exec: unknown,
      result: unknown,
      next: () => Promise<{ kind: 'accept' }>,
    ) => Promise<unknown>
    const stdout = 'output '.repeat(200)
    const exec = {
      name: 'pwsh',
      arguments: { command: 'git diff' },
      signal: new AbortController().signal,
    }
    const result = {
      isError: false,
      value: {
        kind: 'foreground',
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        stdout: { text: stdout, truncated: false },
        stderr: { text: '', truncated: false },
      },
      content: [{ type: 'text', text: stdout }],
    }
    await expect(listener(exec, result, async () => ({ kind: 'accept' }))).resolves.toEqual({
      kind: 'accept',
    })
  })
})
