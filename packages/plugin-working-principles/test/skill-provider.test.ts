import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const assetsDir = join(packageDir, 'assets')
const contractAsset = readFileSync(join(assetsDir, 'working-principles', 'contract.md'), 'utf8')
const principleAsset = readFileSync(join(assetsDir, 'working-principles', 'SKILL.md'), 'utf8')
const verifyAsset = readFileSync(join(assetsDir, 'verify-change', 'SKILL.md'), 'utf8')
const budgetAsset = readFileSync(join(assetsDir, 'instruction-budget', 'SKILL.md'), 'utf8')
const interfaceDesignAsset = readFileSync(join(assetsDir, 'interface-design', 'SKILL.md'), 'utf8')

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
  get?: (name: string) => unknown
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
  providers: SkillProviderShape[]
  sections: PromptSectionShape[]
}

function createContext(): ContextHarness {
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
        // The policy variable is exercised by the prompt test.
      },
    },
  }
  return { ctx, providers, sections }
}

/** Read `name` and the folded `description` from an asset's frontmatter. */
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

  it('lists every candidate under one bundled provider', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)

    expect(providers).toHaveLength(1)
    const provider = providers[0]
    expect(provider?.name).toBe('dsh-studio-working-principles')
    const candidates = (await provider?.list()) ?? []
    expect(candidates.map((candidate) => candidate.name)).toEqual([
      'working-principles',
      'verify-change',
      'instruction-budget',
      'interface-design',
    ])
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

  it('keeps every catalog description identical to its asset frontmatter', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const candidates = (await providers[0]?.list()) ?? []
    const assets = new Map([
      ['working-principles', principleAsset],
      ['verify-change', verifyAsset],
      ['instruction-budget', budgetAsset],
      ['interface-design', interfaceDesignAsset],
    ])
    for (const candidate of candidates) {
      const asset = assets.get(candidate.name)
      expect(asset, `missing asset for ${candidate.name}`).toBeDefined()
      if (asset === undefined) continue
      expect(collapse(candidate.description)).toBe(collapse(frontmatter(asset).description))
      expect(frontmatter(asset).name).toBe(candidate.name)
    }
  })

  it('registers the contract as an always-on section after the packaged ruleset', async () => {
    const plugin = await loadPlugin()
    const { ctx, sections } = createContext()
    plugin.apply(ctx)

    expect(sections).toHaveLength(1)
    const section = sections[0]
    expect(section?.name).toBe('dsh-studio:working-principles')
    expect(section?.order).toBe(110)
    expect(section?.interpolate).not.toBe(false)
    expect(section?.text.startsWith(contractAsset)).toBe(true)
    const footer = section?.text.slice(contractAsset.length) ?? ''
    expect(footer).toContain('stop working principles')
    expect(footer).toContain('normal mode')
    expect(footer).toContain('alwaysOn: false')
    expect(footer).not.toContain('/working-principles')
  })

  it('includes the goal-round policy in the assembled always-on section', async () => {
    const plugin = await loadPlugin()
    const { ctx, sections } = createContext()
    plugin.apply(ctx)
    const text = sections[0]?.text ?? ''
    expect(text).toContain('`job_output(wait: true)`')
    expect(text).toContain('max_goal_rounds')
    expect(text).toContain('one checkable user-only obstacle')
  })

  it('skips only the always-on section when asked to via configuration', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers, sections } = createContext()
    plugin.apply(ctx, { alwaysOn: false })

    expect(sections).toHaveLength(0)
    expect(providers).toHaveLength(1)
  })

  it('loads a body followed exactly by the adapter note', async () => {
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
  })

  it('loads review guidance with the repair order, bounded budget, and deferral timing', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const provider = providers[0]
    const candidate = (await provider?.list())?.find((entry) => entry.name === 'working-principles')
    expect(provider).toBeDefined()
    expect(candidate).toBeDefined()
    if (provider === undefined || candidate === undefined) return

    const definition = await provider.get(candidate, {})
    expect(definition?.name).toBe('working-principles')
    const guidance = collapse(definition?.content ?? '')
    const repairedInOrder = [
      'remove the unnecessary path',
      'eliminate the state that permits the failure',
      'simplify or tighten the contract',
      'reuse or consolidate an existing mechanism',
      'repair the shared root cause',
      'add a local guard only when the earlier options cannot satisfy the approved contract',
    ]
    const positions = repairedInOrder.map((step) => guidance.toLowerCase().indexOf(step))
    expect(positions.every((position) => position >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((left, right) => left - right))

    expect(guidance).toContain('one initial review and at most one repair and re-review')
    expect(guidance).toContain('only a current `PASS` ends the obligation')
    expect(guidance).toContain('send the work back to design or park the change')
    expect(guidance).toContain("never edit the active change's `issues.md` to record a deferral")
    expect(guidance).toContain('before archive without editing the reviewed inputs')
    expect(guidance).toContain(
      'After the standard archive and any managed merge relying on that integration evidence have completed',
    )
    expect(guidance).toContain("archived change's `issues.md`")
    expect(guidance).toContain('preserving existing entries and avoiding duplicates')
    expect(guidance).not.toContain('Three rounds is enough')
    expect(guidance).not.toContain("deferred to the change's `issues.md`")
  })

  it('loads the laser focus rationale and preserves review obligations', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const provider = providers[0]
    const candidate = (await provider?.list())?.find((entry) => entry.name === 'working-principles')
    if (provider === undefined || candidate === undefined) return

    const definition = await provider.get(candidate, {})
    const guidance = collapse(definition?.content ?? '')
    expect(guidance).toContain('Keep the same set across checkpoints, handoffs and review rounds.')
    expect(guidance).toContain(
      'A single change already able to use all available capacity is that set; do not add another just because another executor is free.',
    )
    expect(guidance).toContain('An idle worker alone is no reason to open another change.')
    expect(guidance).toContain('Direct freed capacity to the remaining changes.')
    expect(guidance).toContain(
      'Carry each change through every required review, verification and integration gate.',
    )
    expect(guidance).toContain(
      'If a resource cannot help the set now, use it for the smallest useful piece of other ready, authorized work, even while the set is progressing.',
    )
    expect(guidance).toContain(
      'As soon as the set can use that resource again, return it at the first safe handoff.',
    )
    expect(guidance).toContain(
      'An active review or other running operation is not a safe handoff: do not interrupt it; wait for it to finish before returning the resource.',
    )
    expect(guidance).toContain('Avoidable idle time is an anti-pattern.')
    expect(guidance).toContain(
      'A resource is needlessly idle when it could safely advance useful, authorized work that is ready now.',
    )
    expect(guidance).toContain('Apply each restriction only to the work it excludes.')
    expect(guidance).toContain(
      'While one operation is pending, assign all available resources to compatible work.',
    )
    expect(guidance).toContain(
      'Before each wait, at checkpoints and whenever work or capacity changes,',
    )
    expect(guidance).toContain(
      'When no compatible work is ready, observe the existing job or wait for the dependency to clear.',
    )
    expect(guidance).toContain('Never invent work, repeat a check or poll just to appear busy.')
    expect(guidance).toContain('Never cancel a valid review merely to rearrange priorities.')
    expect(guidance).not.toContain('Default to one active change.')
  })

  it('explains switching the session into the harness worktree on any project', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const provider = providers[0]
    const candidate = (await provider?.list())?.find((entry) => entry.name === 'working-principles')
    if (provider === undefined || candidate === undefined) return

    const definition = await provider.get(candidate, {})
    const guidance = collapse(definition?.content ?? '')
    expect(guidance).toContain(
      'Create or enter it with the harness `enter_worktree` tool before the first edit',
    )
    expect(guidance).toContain(
      'without an existing name it creates the branch and worktree and switches into it',
    )
    expect(guidance).toContain('handoff worktree is entered by name')
    expect(guidance).toContain("moves the session's working directory")
    expect(guidance).toContain('Environment panel follow the worktree')
    expect(guidance).toContain(
      'Shell `workdir` or `git -C` changes only one command and leaves the session and Environment panel in the old checkout.',
    )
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
