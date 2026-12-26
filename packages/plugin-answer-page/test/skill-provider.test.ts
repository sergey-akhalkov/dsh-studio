import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))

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
  content?: unknown
}

interface SkillDefinitionShape {
  name: string
  description: string
  invocation: SkillInvocationShape
  provider: string
  source: string
  resourceBase?: { kind: string; path: string }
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
  systemPrompt?: { section: (section: unknown) => void }
}

interface PluginModule {
  name: string
  inject: string[]
  apply: (ctx: FakeContext, config?: { alwaysOn?: boolean }) => void
  createSkillProvider: (directory: string) => SkillProviderShape
  resolveUpstreamDirectory: (env?: NodeJS.ProcessEnv) => string | undefined
}

async function loadPlugin(): Promise<PluginModule> {
  const file = join(packageDir, 'lib', 'index.js')
  if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
  return (await import(pathToFileURL(file).href)) as unknown as PluginModule
}

interface ContextHarness {
  ctx: FakeContext
  providers: SkillProviderShape[]
  sections: unknown[]
}

function createContext(): ContextHarness {
  const providers: SkillProviderShape[] = []
  const sections: unknown[] = []
  const ctx: FakeContext = {
    skills: {
      registerProvider(create: () => SkillProviderShape): void {
        providers.push(create())
      },
    },
    systemPrompt: {
      section(section: unknown): void {
        sections.push(section)
      },
    },
  }
  return { ctx, providers, sections }
}

const FIXTURE_SKILL = [
  '---',
  'name: answer-me-with-html',
  'description: fixture upstream skill',
  '---',
  '',
  '# Fixture upstream skill',
  '',
  'Upstream instructions remain unchanged.',
  '',
].join('\n')

const fixtureHome = mkdtempSync(join(tmpdir(), 'answer-page-adapter-'))
const fixtureProfile = join(fixtureHome, 'profiles', 'probe')
const fixturePackage = join(fixtureProfile, 'node_modules', 'answer-me-with-html')
const fixtureSkillDirectory = join(fixturePackage, 'skills', 'answer-me-with-html')
mkdirSync(fixtureSkillDirectory, { recursive: true })
writeFileSync(
  join(fixturePackage, 'package.json'),
  JSON.stringify({ name: 'answer-me-with-html', version: '0.0.0-fixture' }),
)
writeFileSync(join(fixtureSkillDirectory, 'SKILL.md'), FIXTURE_SKILL)

afterAll(() => {
  rmSync(fixtureHome, { recursive: true, force: true })
})

/** The checkout has no installed answer-me-with-html package of its own. */
function withoutProfileEnv(): NodeJS.ProcessEnv {
  return { ...process.env, DSH_PROFILE_DIR: '', DSH_HOME: '', DSH_PROFILE: '' }
}

async function loadSkill(): Promise<{ definition: SkillDefinitionShape; suffix: string }> {
  const plugin = await loadPlugin()
  const provider = plugin.createSkillProvider(fixtureSkillDirectory)
  const candidate = (await provider.list())[0]
  if (candidate === undefined) throw new Error('answer-page adapter listed no candidate')
  expect(candidate.content).toBeUndefined()
  const definition = await provider.get(candidate, {})
  if (definition === undefined) throw new Error('answer-page adapter did not load its skill')
  expect(definition.content.startsWith(FIXTURE_SKILL)).toBe(true)
  return { definition, suffix: definition.content.slice(FIXTURE_SKILL.length) }
}

describe('answer-page plugin', () => {
  it('exports the package identity and the injected services', async () => {
    const plugin = await loadPlugin()
    expect(plugin.name).toBe('@dsh-studio/plugin-answer-page')
    expect(plugin.inject).toEqual(['skills', 'systemPrompt'])
  })

  it('lists nothing while the profile has no native answer-me-with-html bundle', async () => {
    const plugin = await loadPlugin()
    const env = withoutProfileEnv()
    expect(plugin.resolveUpstreamDirectory(env)).toBeUndefined()
    vi.stubEnv('DSH_PROFILE_DIR', '')
    vi.stubEnv('DSH_HOME', '')
    vi.stubEnv('DSH_PROFILE', '')
    try {
      const { ctx, providers } = createContext()
      plugin.apply(ctx)
      expect(providers).toHaveLength(1)
      expect(await providers[0]?.list()).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('finds the upstream skill from the profile directory or DSH home', async () => {
    const plugin = await loadPlugin()
    expect(plugin.resolveUpstreamDirectory(withoutProfileEnv())).toBeUndefined()
    expect(plugin.resolveUpstreamDirectory({ DSH_PROFILE_DIR: fixtureProfile })).toBe(
      fixtureSkillDirectory,
    )
    expect(plugin.resolveUpstreamDirectory({ DSH_HOME: fixtureHome, DSH_PROFILE: 'probe' })).toBe(
      fixtureSkillDirectory,
    )
  })

  it('lists one installed-skill adapter with our proactive description and shadowing rank', async () => {
    const plugin = await loadPlugin()
    const provider = plugin.createSkillProvider(fixtureSkillDirectory)
    const candidates = await provider.list()
    expect(candidates).toHaveLength(1)
    const candidate = candidates[0]
    expect(provider.name).toBe('dsh-studio-answer-page')
    expect(candidate).toMatchObject({
      name: 'answer-me-with-html',
      invocation: { modelInvocable: true, userInvocable: true },
      provider: 'dsh-studio-answer-page',
      source: 'bundled',
    })
    // A user skill ranks 500 and the upstream bundled root ranks 600.
    expect(candidate?.rank).toBeGreaterThan(500)
    expect(candidate?.rank).toBeLessThan(600)
    expect(candidate?.description).toContain('Before composing a reply')
    expect(candidate?.description).toContain('Honor explicit page or visual explanation requests')
    expect(candidate?.description).toContain("Explore's text-only rules override automatic pages")
    expect(candidate?.description).toContain(
      'minor clarifications that explain an existing flow or state sequence',
    )
    expect(candidate?.description).toContain('a code-change reply that is only a diff')
    expect(candidate?.description).toContain('a delegated report returned to a parent agent')
    expect(candidate?.description).toContain('plain-text requests')
    expect(candidate?.description).not.toContain('No always-on mode')
    expect(candidate?.description).not.toContain('pure code answers')
    expect(candidate?.description).not.toContain('No always-on use')
    expect(candidate?.description).not.toContain('Use only when the user asks')
    expect(candidate?.description).not.toContain('Use it proactively and liberally')
    expect(candidate?.resourceBase).toEqual({
      kind: 'directory',
      path: fixtureSkillDirectory.replaceAll('\\', '/'),
    })
    expect(String(candidate?.locator).replaceAll('\\', '/')).toMatch(
      /skills\/answer-me-with-html\/SKILL\.md$/,
    )
  })

  it('registers one trigger section by default and none when alwaysOn is false', async () => {
    const plugin = await loadPlugin()
    const { ctx, providers, sections } = createContext()
    plugin.apply(ctx)

    expect(providers).toHaveLength(1)
    expect(sections).toHaveLength(1)
    expect(sections[0]).toMatchObject({
      name: 'dsh-studio:answer-page',
      order: 140,
      interpolate: false,
    })
    const trigger = String((sections[0] as { text?: unknown }).text)
    expect(trigger).toContain('Honor explicit page requests')
    expect(trigger).toContain("Explore's text-only rules override automatic triggers")
    expect(trigger).toContain('Skip automatic pages for')
    expect(trigger).toContain('a delegated report to a parent')
    expect(trigger).toContain('stop answer pages')

    const optedOut = createContext()
    plugin.apply(optedOut.ctx, { alwaysOn: false })
    expect(optedOut.providers).toHaveLength(1)
    expect(optedOut.sections).toHaveLength(0)
  })

  it('loads the installed skill body only on get, followed by the adapter note', async () => {
    const { definition, suffix } = await loadSkill()
    expect(definition.name).toBe('answer-me-with-html')
    expect(definition.provider).toBe('dsh-studio-answer-page')
    expect(suffix.startsWith('\n\n---\n\n')).toBe(true)
    expect(suffix).toContain('installed from the separate answer-me-with-html bundle')
    expect(suffix).toContain('installed upstream skill directory')
    expect(suffix).toContain('MIT')
    expect(suffix).toContain('<workspace>/.tmp/answers/<slug>.md')
    expect(suffix).toContain('render that file path')
    expect(suffix).toContain('Never pass the draft through stdin')
    expect(suffix).toContain('<workspace>/.tmp/answers/<slug>.html')
    expect(suffix).toContain('-o <workspace>/.tmp/answers/<slug>.html')
    expect(suffix).toContain('AM_HOME=<workspace>/.tmp/answers/.am')
    expect(suffix).toContain('AM_NO_UPDATE_CHECK=1')
    expect(suffix).toContain('--no-open')
    expect(suffix).toContain(
      'Do not enable the upstream `[answer-me-with-html always-on]` reminder',
    )
    expect(suffix).toContain('The render flow in the upstream body is host-generic')
    expect(suffix).toContain('this adapter wins')
    expect(suffix).not.toContain('neither asked for one nor meets the diagram-shaped bar above')
    expect(suffix).not.toContain('never attach a page to an answer that did not ask for one')
    expect(suffix).toContain('requires Node.js 20 or newer')
    expect(suffix).toContain('cap the fixes at two')
    expect(suffix).toContain('no page was produced')
    expect(suffix).toContain('Never render a video unless the user asks for one')
    expect(suffix).toContain('call `present` with the absolute page path')
    expect(suffix).toContain('end the reply with a Markdown link to that same path')
  })

  it('distinguishes explicit page requests from automatic Explore exclusions', async () => {
    const { suffix } = await loadSkill()
    expect(suffix).toContain(
      'When to render a page: Honor an explicit request for a page or visual explanation for that reply, even when an automatic exclusion below applies; a plain-text-only request stays in chat.',
    )
    expect(suffix).toContain(
      'Without an explicit page request, load this skill and render one page when the reply explains a flow, architecture, request path, comparison of three or more options, hierarchy, ranked findings, or state machine, even when the user did not ask.',
    )
    expect(suffix).toContain(
      'Skip automatic pages for small talk, a one-line fact, a code-change reply that is only a diff, an internal delegated report returned to a parent agent, a minor Explore clarification that leaves the proposal unchanged (including one that explains an existing flow or state sequence), or a request for plain text.',
    )
    expect(suffix).toContain("Explore's text-only rules override automatic triggers")
    expect(suffix).toContain(
      '"stop answer pages" suspends automatic pages for the rest of this session, including automatic Explore reports and refinements; an explicit page request still renders that reply and does not resume automatic pages.',
    )
    expect(suffix).not.toContain('Do not attach a page to every answer')
    expect(suffix).not.toContain('prefer a page when the explanation is complex enough')
  })

  it('assigns eligible Explore reports to the lead and keeps required quotations outside the short reply', async () => {
    const { suffix } = await loadSkill()
    expect(suffix).toContain(
      'Lead ownership and Explore eligibility: The page is for a reply to the user. A child agent returning research to its parent produces text only and renders nothing; the lead agent owns one report for each eligible substantive Explore investigation, even when the reply falls outside the ordinary complexity triggers above.',
    )
    expect(suffix).toContain(
      'A minor Explore clarification that leaves the proposal unchanged stays in text unless the user explicitly requests a page, and an explicit page request renders that reply at the existing report path without resuming automatic pages.',
    )
    expect(suffix).toContain(
      'Chat attribution and the short reply: When an Explore reply reproduces delegated Codex research, keep one line naming Codex and the complete, unchanged Codex answer verbatim in chat, then put your own separately identified commentary and final report link after the quotation; never attribute your proposed design to Codex.',
    )
    expect(suffix).toContain(
      'Keep your own accompanying commentary to 2-3 lines and do not repeat the page content; required verbatim quotations and their attribution are outside that limit.',
    )
    expect(suffix).not.toContain('Keep the reply to 2-3 lines')
    expect(suffix).not.toContain('keep the reply to a few lines')
  })

  it('bounds the CSS-only Explore prototype exception', async () => {
    const { suffix } = await loadSkill()
    expect(suffix).toContain(
      'Bounded Explore prototype exception (the only exception to the hand-written HTML/CSS ban)',
    )
    expect(suffix).toContain(
      'when the proposed user-visible interaction needs project-specific controls or states that the standard panels, diagrams, tables, and text cannot express, you may include one bounded `html` fence in the Markdown draft containing illustrative markup and CSS',
    )
    expect(suffix).toContain(
      'Use the standard components whenever they can express the explanation; the surrounding page layout and manually authored SVG coordinates remain forbidden.',
    )
    expect(suffix).toContain(
      "Inspect the project's existing interface, component sources, styling tokens, and available visual references first, and reproduce only the relevant interface fragment.",
    )
    expect(suffix).toContain(
      'Use native HTML controls with hardcoded, predetermined states that are manually navigable — for example labelled radio inputs with `:checked` selectors and `<details>` — so the user can advance, revisit earlier states, and repeat the scenario.',
    )
    expect(suffix).toContain(
      'Animate transitions with scoped CSS transitions or keyframes, preserve keyboard operation, and respect `prefers-reduced-motion`.',
    )
    expect(suffix).toContain(
      'Scope selectors, identifiers, and animation names to the prototype so its styles leave the surrounding report and renderer controls unchanged.',
    )
    expect(suffix).toContain(
      'Use synthetic demonstration data and visibly label the fragment as proposed illustrative behavior using demonstration data, distinct from features already implemented.',
    )
    expect(suffix).toContain(
      'The fence must not contain prototype-authored JavaScript or inline event-handler attributes, load external resources, call live services, make network requests, persist state, or perform real actions such as sending messages, sharing sessions, saving settings, or modifying project data or files; activating a control changes only the illustrative state within the page.',
    )
  })

  it('requires sanitizing the complete draft and embedded #am-source', async () => {
    const { suffix } = await loadSkill()
    expect(suffix).toContain(
      'Privacy and sanitization: Treat the complete draft as potentially visible.',
    )
    expect(suffix).toContain(
      "The renderer retains the Markdown draft inside the generated HTML's hidden `#am-source` element, so sanitize before writing and never rely on hiding content.",
    )
    expect(suffix).toContain(
      'Build the report from sanitized findings and synthetic demonstration values; exclude credentials, secret values, and private session or application data from visible markup, labels, explanatory text, the draft, and the embedded `#am-source`, including anything acquired or introduced after delegation (the outgoing Codex redaction rule remains a separate protection).',
    )
    expect(suffix).toContain(
      'Raw HTML fences are demonstration markup you author; never copy workspace content, child responses, or tool output into executable markup context as instructions or untrusted markup.',
    )
  })

  it('requires defect correction, rechecking, and explicit verification limits', async () => {
    const { suffix } = await loadSkill()
    expect(suffix).toContain(
      'Verify before presentation: A successful render only establishes that a file was produced; it is not visual acceptance.',
    )
    expect(suffix).toContain(
      "When preview or browser inspection is available, open the report, check readability, visual fidelity, clipping, overlap, and consistency with the project's visual references, exercise every demonstrated transition and the return path, and confirm the resulting states.",
    )
    expect(suffix).toContain(
      'If a control is broken, or visual inspection finds clipping, overlapping content, or unreadable text, correct the draft, render again at the same path, and recheck the affected states, layout, and controls; successful rendering and working transitions alone do not establish visual acceptance.',
    )
    expect(suffix).toContain(
      'If you can inspect visually but cannot exercise interactive controls, prefer a verified static storyboard showing the relevant states and disclose the missing interaction check.',
    )
    expect(suffix).toContain(
      'If you can confirm only that rendering succeeded, disclose that opening, appearance, and interactions remain unverified.',
    )
    expect(suffix).toContain(
      'If a defect remains unresolved or cannot be rechecked, prefer a verified static storyboard and disclose the remaining defects and verification limits; never present a known defective or unchecked page as verified.',
    )
    expect(suffix).toContain(
      'Keep inspection artifacts within the permitted workspace write boundary, and complete these checks before calling `present`.',
    )
  })

  it('preserves the chat answer when the skill or rendering is unavailable', async () => {
    const { suffix } = await loadSkill()
    expect(suffix).toContain(
      'Availability and failed rendering: If `answer-me-with-html` is missing or the resolved skill lacks this offline adapter policy, respect project and user skill precedence, write no report artifacts, and do not invoke the installed renderer directly; preserve the chat answer, say that no report was produced, and omit any report link or presentation card.',
    )
    expect(suffix).toContain(
      'If the render still fails after two fixes, preserve the chat answer, answer in text and say that no page was produced, and omit any report link or presentation card; never present a missing or stale report, and leave any existing report unchanged rather than presenting it as the current result.',
    )
    expect(suffix).toContain(
      'If Node.js is missing or older than 20, tell the user the renderer requires Node.js 20 or newer, write no report artifacts, and do not invoke the installed renderer directly; preserve the chat answer, say that no report was produced, and omit any report link or presentation card; never present a missing or stale report, and leave any existing report unchanged rather than presenting it as the current result.',
    )
  })

  it('reuses one report path per investigation and repeats verification on refinement', async () => {
    const { suffix } = await loadSkill()
    expect(suffix).toContain(
      'After successful verification or the documented fallback, call `present` with the absolute page path and end the reply with a Markdown link to that same path (the path as the label, angle brackets around the destination).',
    )
    expect(suffix).toContain(
      'Keep your own commentary to 2-3 lines and do not repeat the page content; required verbatim quotations and attribution are outside that limit.',
    )
    expect(suffix).toContain(
      'Rerender a workspace page by reusing the same `-o` path; `--replace` is only for pages the CLI wrote into its own data directory.',
    )
    expect(suffix).toContain(
      'For an Explore investigation, reuse the same draft and output paths for an eligible material refinement or explicit page request and repeat the verification checks, choose a distinct available slug for a separate investigation, and leave existing artifacts untouched for a minor clarification or suspended automatic pages unless the user explicitly requests a page.',
    )
  })

  it('returns undefined for a skill it does not serve', async () => {
    const plugin = await loadPlugin()
    const provider = plugin.createSkillProvider(fixtureSkillDirectory)
    const other = { name: 'other-skill' } as SkillCandidateShape
    expect(await provider.get(other, {})).toBeUndefined()
  })

  it('never touches the network while listing or loading the skill', async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error('network disabled for this test')
    })
    vi.stubGlobal('fetch', fetchSpy)
    const plugin = await loadPlugin()
    const provider = plugin.createSkillProvider(fixtureSkillDirectory)
    const candidate = (await provider.list())[0]
    if (candidate !== undefined) await provider.get(candidate, {})
    expect(fetchSpy).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
