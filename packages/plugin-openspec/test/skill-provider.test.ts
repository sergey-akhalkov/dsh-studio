import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const lock = JSON.parse(readFileSync(join(packageDir, 'openspec.lock.json'), 'utf8')) as {
  upstream: { version: string }
  skills: Array<{ name: string; description: string; path: string; bytes: number; sha256: string }>
  license: { path: string; bytes: number; sha256: string }
}

const guidancePath = join(packageDir, 'assets', 'guidance', 'task-lanes.md')
const guidance = readFileSync(guidancePath, 'utf8')
const guidanceSkills = new Set([
  'openspec-apply-change',
  'openspec-propose',
  'openspec-update-change',
])
const exploreGuidancePath = join(packageDir, 'assets', 'guidance', 'explore-handoff.md')
const exploreGuidance = readFileSync(exploreGuidancePath, 'utf8')
const exploreSkill = 'openspec-explore'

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

interface SectionShape {
  name: string
  order: number
  text: string
}

interface FakeContext {
  skills: { registerProvider: (create: () => SkillProviderShape) => void }
  systemPrompt: { section: (section: SectionShape) => void }
  get: (name: string) => undefined
}

interface PluginModule {
  name: string
  inject: string[]
  apply: (ctx: FakeContext, config?: { alwaysOn?: boolean }) => void
  assertGuidanceTargets: (skills: ReadonlyArray<{ name: string }>) => void
}

async function loadPlugin(): Promise<PluginModule> {
  const file = join(packageDir, 'lib', 'index.js')
  return (await import(pathToFileURL(file).href)) as unknown as PluginModule
}

function createContext(): {
  ctx: FakeContext
  providers: SkillProviderShape[]
  sections: SectionShape[]
} {
  const providers: SkillProviderShape[] = []
  const sections: SectionShape[] = []
  const ctx: FakeContext = {
    skills: {
      registerProvider(create: () => SkillProviderShape): void {
        providers.push(create())
      },
    },
    systemPrompt: {
      section(section: SectionShape): void {
        sections.push(section)
      },
    },
    get: () => undefined,
  }
  return { ctx, providers, sections }
}

function stripFrontmatter(text: string): string {
  return text.replace(/^---\n[\s\S]*?\n---\n?/, '').replace(/^\n+/, '')
}

async function loadExploreText(config?: { alwaysOn?: boolean }): Promise<{
  text: string
  candidates: SkillCandidateShape[]
  sections: SectionShape[]
}> {
  const plugin = await loadPlugin()
  const { ctx, providers, sections } = createContext()
  plugin.apply(ctx, config)
  const provider = providers[0]
  if (provider === undefined) throw new Error('provider was not registered')
  const candidates = await provider.list()
  const candidate = candidates.find((entry) => entry.name === exploreSkill)
  if (candidate === undefined) throw new Error('explore candidate was not listed')
  const definition = await provider.get(candidate, {})
  return { text: (definition?.content ?? '').replace(/\s+/gu, ' '), candidates, sections }
}

describe('openspec plugin', () => {
  it('exports the package identity and the injected service', async () => {
    const plugin = await loadPlugin()
    expect(plugin.name).toBe('@dsh-studio/plugin-openspec')
    expect(plugin.inject).toEqual(['skills', 'systemPrompt'])
  })

  it('lists the six pinned skills with the bundled rank and description', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)

    expect(providers).toHaveLength(1)
    const provider = providers[0]
    expect(provider?.name).toBe('dsh-studio-openspec')
    const candidates = (await provider?.list()) ?? []
    expect(candidates.map((candidate) => candidate.name)).toEqual(
      lock.skills.map((skill) => skill.name),
    )
    for (const candidate of candidates) {
      expect(candidate).toMatchObject({
        provider: 'dsh-studio-openspec',
        source: 'bundled',
        rank: 600,
        resourceBase: { kind: 'directory' },
      })
      expect(candidate.resourceBase?.path.replaceAll('\\', '/')).toMatch(
        /assets\/openspec\/openspec-[a-z-]+$/,
      )
      expect(String(candidate.locator).replaceAll('\\', '/')).toMatch(
        /assets\/openspec\/openspec-[a-z-]+\/SKILL\.md$/,
      )
    }
    expect(candidates.map((candidate) => candidate.description)).toEqual(
      lock.skills.map((skill) => skill.description),
    )
  })

  it('loads each body without frontmatter and appends the adapter note', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const provider = providers[0]
    if (provider === undefined) throw new Error('provider was not registered')
    const candidates = await provider.list()

    for (const candidate of candidates) {
      const record = lock.skills.find((skill) => skill.name === candidate.name)
      if (record === undefined) throw new Error(`missing lock record for ${candidate.name}`)
      const asset = readFileSync(join(packageDir, record.path), 'utf8')
      const body = stripFrontmatter(asset)
      const definition = await provider.get(candidate, {})
      expect(definition?.name).toBe(candidate.name)
      expect(definition?.content.startsWith(body)).toBe(true)
      expect(definition?.content.startsWith('---')).toBe(false)
      expect(definition?.content).toContain(`OpenSpec ${lock.upstream.version}`)
      expect(definition?.content).toContain(
        `npm install -g @fission-ai/openspec@${lock.upstream.version}`,
      )
      expect(definition?.content).toContain('--tools none')
      expect(definition?.content).toContain('.dsh/skills/openspec-')
      const content = definition?.content ?? ''
      if (guidanceSkills.has(candidate.name)) {
        expect(content).toContain('## Task lanes (dsh-studio guidance)')
        expect(content).toContain(guidance.trim())
        expect(content.indexOf('## Task lanes (dsh-studio guidance)')).toBeLessThan(
          content.indexOf('DeepSeek Harness adapter:'),
        )
      } else {
        expect(content).not.toContain('## Task lanes (dsh-studio guidance)')
      }
      if (candidate.name === exploreSkill) {
        expect(content).toContain('## Explore handoff (dsh-studio guidance)')
        expect(content).toContain(exploreGuidance.trim())
        expect(content.indexOf('## Explore handoff (dsh-studio guidance)')).toBeGreaterThanOrEqual(
          body.length,
        )
        expect(content.indexOf('## Explore handoff (dsh-studio guidance)')).toBeLessThan(
          content.indexOf('DeepSeek Harness adapter:'),
        )
      } else {
        expect(content).not.toContain('## Explore handoff (dsh-studio guidance)')
        expect(content).not.toContain(exploreGuidance.trim())
      }
      expect(content.trimEnd().endsWith('does not install runtime prerequisites.')).toBe(true)
    }
  })

  it('states the explore handoff contract in the loaded explore text', async () => {
    const { text } = await loadExploreText()

    expect(text).toContain('## Explore handoff (dsh-studio guidance)')
    expect(text).toContain('For the first answer with delegation active')
    expect(text).toContain('this overrides "The Stance" and "Planning a Change"')
    expect(text).toContain('other guardrails apply, explore never implements')
    expect(text).toContain('Answer fact lookups directly')
    expect(text).toContain('Start read-only, text-only `subagent_codex`')
    expect(text).toContain(
      'with the redacted verbatim request in its original language and evidence pack',
    )
    expect(text).toContain("request a text-only answer in user's language")
    expect(text).toContain(
      '`Facts` (workspace-verifiable claims with `path:line-line`, command output, or quote)',
    )
    expect(text).toContain('`Constraints` (sourced)')
    expect(text).toContain('`Open questions` (questions only)')
    expect(text).toContain(
      'exclude unverifiable claims, analysis, recommendations, preferences, rankings, option comparisons, proposed designs',
    )
    expect(text).toContain('Put complete Codex text verbatim under one line naming Codex')
    expect(text).toContain(
      'For context, start a fresh `subagent_codex` with the prior answer and request',
    )
    const suspensionStart = text.indexOf('`stop change delegation`')
    expect(suspensionStart).toBeGreaterThanOrEqual(0)
    const suspension = text.slice(suspensionStart, suspensionStart + 400)
    expect(suspension).toContain('`normal mode`')
    expect(suspension).toContain('ends `subagent_codex`')
    expect(suspension).toContain('`stop answer pages`')
    expect(suspension).toContain('suspends automatic pages for the rest of this session')
    expect(suspension).toContain('including new investigations and updates')
    expect(suspension).toContain(
      'explicit one-off requests render without resuming automatic pages',
    )
    expect(text).not.toContain('future automatic pages')
    expect(text).toContain(
      "If Codex fails/unusable, report it in one line and answer yourself in the user's language",
    )
    expect(text).toContain('never attribute answer/report to Codex')
    expect(text).toContain('Before each `subagent_codex` call')
    expect(text).toContain(
      'replace credentials, tokens, keys, and secrets, including follow-ups, with synthetic markers',
    )
    expect(text).toContain('name redactions without values')
    expect(text).toContain('raw exposure is disclosure')
  })

  it('assigns eligible visual reports to the lead and keeps automatic exclusions text-only', async () => {
    const { text } = await loadExploreText()

    expect(text).toContain('Lead owns the report')
    expect(text).toContain(
      'produce one self-contained HTML report with `answer-me-with-html` for substantive investigations',
    )
    expect(text).toContain('Unless plain-text-only or pages suspended')
    expect(text).toContain('Explicit page/visual requests override automatic exclusions')
    expect(text).toContain(
      'facts, unchanged minor clarifications (even explaining a flow/state sequence), suspended pages',
    )
    expect(text).toContain('explicit requests update that path without resuming automatic pages')
    expect(text).toContain("Separate findings, proposals, questions; not Codex's")
  })

  it('covers missing and incompatible local skills without registering Answer Page', async () => {
    const { text, candidates } = await loadExploreText()

    expect(candidates.map((candidate) => candidate.name)).not.toContain('answer-me-with-html')
    expect(text).toContain('Respect local skill precedence')
    expect(text).toContain(
      'Use the shipped `scripts/am.mjs` renderer when compatible; never bypass local overrides or missing/incompatible policy',
    )
    expect(text).not.toContain("don't bypass overrides or call the packaged renderer")
    expect(text).toContain(
      'before writing require compatible offline adapter policy from resolved `answer-me-with-html` (offline, workspace-confined, bounded prototypes)',
    )
    expect(text).toContain(
      'If missing/incompatible or retries fail: keep chat answer, write nothing, state no report was produced, leave old reports, omit stale links/cards',
    )
  })

  it('keeps new Explore investigations suspended for the session and allows one-off explicit pages', async () => {
    const { text } = await loadExploreText()

    expect(text).toContain(
      '`stop answer pages` suspends automatic pages for the rest of this session, including new investigations and updates',
    )
    expect(text).toContain('explicit one-off requests render without resuming automatic pages')
    expect(text).not.toContain('future automatic pages')
  })

  it('authorizes only lead-owned temporary report writes without child writes or implementation', async () => {
    const { text } = await loadExploreText()

    expect(text).toContain(
      'As lead, write only draft/HTML/renderer state under `<workspace>/.tmp/answers/` without separate confirmation',
    )
    expect(text).toContain('forbid child writes, installs, implementation')
    expect(text).toContain(
      'Neither agent implements, installs, or edits project files; other restrictions stay',
    )
  })

  it('requires project-faithful prototypes, verified states, and one reused report', async () => {
    const { text } = await loadExploreText()

    expect(text).toContain(
      'Include a clearly labelled illustrative prototype for proposed interfaces, interactions, state transitions, or visible outcomes',
    )
    expect(text).toContain('Match project layout, controls, typography, colors, interactions')
    expect(text).toContain(
      'Use synthetic data, hardcoded states, manual navigation, animated transitions, background states without running',
    )
    expect(text).toContain('Label proposed behavior/demo data, not existing features')
    expect(text).toContain('Internal changes with no visible behavior: diagrams/text, no prototype')
    expect(text).toContain(
      'Material refinements or explicit page requests update draft/prototype at existing paths, recheck, never create a second report',
    )
    expect(text).toContain(
      'Minor clarifications/suspended pages leave artifacts untouched unless requested; separate investigations use distinct slugs',
    )
    expect(text).toContain(
      'Failed refinement: leave old report, keep updated chat answer, state no updated report was produced, omit stale links/cards',
    )
  })

  it('requires correction and rechecking of display and interaction defects', async () => {
    const { text } = await loadExploreText()

    expect(text).toContain(
      'Open if possible; check readability, clipping, overlap, controls, transitions, return',
    )
    expect(text).toContain('Fix and recheck display/interaction defects, re-rendering same path')
    expect(text).toContain('Disclose unverified opening/appearance/interactions')
    expect(text).toContain(
      'if inspection is unavailable or defects unresolved/uncheckable, prefer verified static storyboard and disclose limits',
    )
    expect(text).toContain('Never present known defective/unchecked results as verified')
  })

  it('places separately identified lead commentary after the full Codex quotation', async () => {
    const { text } = await loadExploreText()

    const quotation = text.indexOf('Put complete Codex text verbatim under one line naming Codex')
    const lead = text.indexOf('After it, add separately identified lead commentary/report link')
    expect(quotation).toBeGreaterThanOrEqual(0)
    expect(lead).toBeGreaterThan(quotation)
    expect(text).toContain('the 2-3 line limit excludes quotation/attribution')
    expect(text).toContain(
      "If Codex fails/unusable, report it in one line and answer yourself in the user's language",
    )
    expect(text).toContain('never attribute answer/report to Codex')
  })

  it('keeps the explore fallback in the skill when alwaysOn is false', async () => {
    const { sections, text } = await loadExploreText({ alwaysOn: false })
    expect(sections).toHaveLength(0)
    expect(text).toContain(
      "If Codex fails/unusable, report it in one line and answer yourself in the user's language",
    )
    expect(text).toContain('never attribute answer/report to Codex')
    expect(text).toContain('report policy still applies')
    expect(text).toContain('`alwaysOn: false`')
  })

  it('keeps the explore handoff out of catalog descriptions and the idle prompt', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers, sections } = createContext()
    plugin.apply(ctx)
    const candidates = (await providers[0]?.list()) ?? []
    expect(candidates).toHaveLength(6)
    const catalog = candidates.map((candidate) => candidate.description).join(' ')
    expect(catalog).not.toContain('Explore handoff')
    expect(catalog).not.toContain('subagent_codex')
    expect(sections.map((section) => section.name)).toEqual(['dsh-studio:change-delegation'])
    for (const section of sections) {
      expect(section.text).not.toContain('## Explore handoff (dsh-studio guidance)')
      expect(section.text).not.toContain(exploreGuidance.trim())
    }
  })

  it('ships the explore handoff outside the pinned asset directory', () => {
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
      files: string[]
    }
    expect(manifest.files).toContain('assets/guidance/explore-handoff.md')
    expect(exploreGuidancePath.replaceAll('\\', '/')).not.toContain('/assets/openspec/')
    expect(Buffer.byteLength(exploreGuidance, 'utf8')).toBeLessThan(4096)
    expect(exploreGuidance).not.toContain('\r')
    expect(exploreGuidance.endsWith('\n')).toBe(true)
  })

  it('requires a work-only single-lane reason and one apply-start lane check', () => {
    const text = guidance.replace(/\s+/gu, ' ')
    expect(text).toContain("Name each lane's owned paths in its heading")
    expect(text).toContain(
      'one work constraint, meaning a shared hot file, generated output, or a serial gate',
    )
    expect(text).toContain(
      'A task-review or archive process is not a work constraint and is never a single-lane reason',
    )
    expect(text).toContain(
      'When applying, before the first implementation task, read the level-2 headings once and assign each independent lane to a worker or record its serial decision',
    )
    expect(text).toContain('`workflows` `note` action')
    expect(text).toContain('no new tool or state')
    expect(text).toContain('definitionId: "task-review"')
    expect(text).toContain(
      'restore snapshot support and re-run, or defer writes until the run settles',
    )
    expect(text).toContain('Never wait with a blocking sleep')
    expect(guidance).not.toContain(['task', 'progress'].join('_'))
  })

  it('starts every due lane at once and treats the waiting close as the verdict pause', () => {
    const text = guidance.replace(/\s+/gu, ' ')
    expect(text).toContain("When any task of a lane is checked, start that lane's review at once")
    expect(text).toContain('one selector-free `workflows(action: "start", all: true)` call')
    expect(text).toContain('for the calling session and workspace')
    expect(text).toContain('Start every due lane in the same pass')
    expect(text).toContain("no lane waits for another's verdict")
    expect(text).toContain('already live')
    expect(text).toContain('address a refusal')
    expect(text).toContain('section: "<section key>"')
    expect(text).toContain('omit `all: true`')
    expect(text).toContain("from the session rooted in that lane's own worktree")
    expect(text).toContain('reviews/<taskId>.json')
    expect(text).toContain('The combined revision still needs its integration review')
    expect(text).toContain(
      'While a review runs on a frozen snapshot, keep implementing another independent lane',
    )
    expect(text).toContain('Treat the waiting close as the pause for a verdict')
    expect(text).toContain('the next turn resumes the loop on the same lane unit')
    expect(text).toContain('The waiting close approves nothing')
    expect(text).toContain('collect the record before ticking coverage or archive')
  })

  it('carries both dispatch tactics into every loaded task-lane skill body', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const provider = providers[0]
    if (provider === undefined) throw new Error('provider was not registered')
    const candidates = await provider.list()
    for (const name of ['openspec-apply-change', 'openspec-propose', 'openspec-update-change']) {
      const candidate = candidates.find((entry) => entry.name === name)
      if (candidate === undefined) throw new Error(`${name} was not listed`)
      const text = ((await provider.get(candidate, {}))?.content ?? '').replace(/\s+/gu, ' ')
      expect(text).toContain('one selector-free `workflows(action: "start", all: true)` call')
      expect(text).toContain("the session rooted in that lane's own worktree")
      expect(text).toContain('reviews/<taskId>.json')
    }
  })

  it('ships the task-lane guidance outside the pinned asset directory', () => {
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
      files: string[]
    }
    expect(manifest.files).toContain('assets/guidance/task-lanes.md')
    expect(guidancePath.replaceAll('\\', '/')).not.toContain('/assets/openspec/')
    expect(Buffer.byteLength(guidance, 'utf8')).toBeLessThan(4096)
    expect(guidance).not.toContain('\r')
  })

  it('requires the final implementation-conformance task in every loaded task skill', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const provider = providers[0]
    if (provider === undefined) throw new Error('provider was not registered')
    const candidates = await provider.list()
    for (const name of guidanceSkills) {
      const candidate = candidates.find((entry) => entry.name === name)
      if (candidate === undefined) throw new Error(`${name} was not listed`)
      const text = ((await provider.get(candidate, {}))?.content ?? '').replace(/\s+/gu, ' ')
      expect(text).toContain('final serial implementation-conformance task')
      expect(text).toContain(
        'proposal goals, design decisions, and every delta-spec requirement and scenario',
      )
      expect(text).toContain('concrete code and test/check evidence')
      expect(text).toContain('fix every discrepancy before closing')
      expect(text).toContain('needs no project-local `openspec/config.yaml` entry')
    }
  })

  it('keeps the conformance rule plugin-owned without project-local config', () => {
    const text = guidance.replace(/\s+/gu, ' ')
    expect(text).toContain(
      'This plugin-owned rule needs no project-local `openspec/config.yaml` entry',
    )
    expect(text).toContain('Spec-less changes (`skip_specs: true`) still need this final task')
    expect(guidancePath.replaceAll('\\', '/')).not.toContain('/assets/openspec/')
  })

  it('keeps the pinned OpenSpec assets matched to the lock', () => {
    for (const record of [...lock.skills, lock.license]) {
      const bytes = readFileSync(join(packageDir, record.path))
      expect(bytes.byteLength).toBe(record.bytes)
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(record.sha256)
    }
  })

  it('refuses a lock missing a guidance target', async () => {
    const plugin = await loadPlugin()
    const realSkills = lock.skills.map((skill) => ({ name: skill.name }))
    expect(() => plugin.assertGuidanceTargets(realSkills)).not.toThrow()
    for (const skillName of [...guidanceSkills, exploreSkill]) {
      const missing = realSkills.filter((skill) => skill.name !== skillName)
      expect(() => plugin.assertGuidanceTargets(missing)).toThrow(skillName)
    }
  })

  it('returns nothing for a name it does not ship', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers } = createContext()
    plugin.apply(ctx)
    const provider = providers[0]
    if (provider === undefined) throw new Error('provider was not registered')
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
