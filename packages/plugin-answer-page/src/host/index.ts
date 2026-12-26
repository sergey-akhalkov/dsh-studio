import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { SkillCandidate, SkillProvider } from '@deepseek-ai/dsh-skill'
import type { PromptSection } from '@deepseek-ai/dsh-system-prompt'

/**
 * Answer-page adapter: shadows the separately installed upstream
 * answer-me-with-html skill with the DSH catalog description and deployment
 * policy, then registers one short always-on trigger section. The upstream
 * bundle owns the skill bytes, references, licenses, and renderer; this plugin
 * ships none of them and lists no skill without that package. The adapter rank
 * sits between a user skill and the bundled root, so a local override still
 * wins.
 */

/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-answer-page'

/** Services the registration depends on. */
export const inject = ['skills', 'systemPrompt']

/** Skill name the installed upstream package declares and this adapter shadows. */
const SKILL_NAME = 'answer-me-with-html'

/** Upstream package name, resolved from the profile that installed it. */
const UPSTREAM_PACKAGE = 'answer-me-with-html'

/** Skill provider name unique inside the global skill layer. */
const PROVIDER_NAME = 'dsh-studio-answer-page'

/** Prompt-section name unique inside the system-prompt registry. */
const SECTION_NAME = 'dsh-studio:answer-page'

/** After Serena (130): the trigger is read when the reply is composed. */
const SECTION_ORDER = 140

/**
 * The decision gate, not the render recipe: paths, flags, and presentation stay
 * in the loaded upstream skill and this adapter's policy note.
 */
const SECTION_TEXT = [
  "Honor explicit page requests. Explore's text-only rules override automatic triggers.",
  'Check before composing the reply. For a flow, architecture, request path, comparison of three or more options,',
  'hierarchy, ranked findings, or state machine, load the answer-me-with-html skill and render one page even when the user did not ask.',
  'After checks, `present` with a brief note and page link. Skip automatic pages for small talk,',
  'a one-line fact, a code-change reply that is only a diff, a delegated report to a parent, or a request for plain text.',
  '"stop answer pages" pauses this trigger for this session.',
].join('\n')

/**
 * Rank between a user skill (500 in the filesystem provider) and the bundled
 * root (600): a local project or user skill still wins, while the adapter
 * shadows the upstream bundled candidate and supplies the DSH catalog line.
 */
const SKILL_RANK = 550

/**
 * Catalog description owned by this repository. The upstream prompt tells the
 * model to use the skill liberally; this line advertises the proactive bar
 * while keeping the simple-answer exclusions and the no-always-on boundary.
 */
const SKILL_DESCRIPTION =
  "Render an answer as one self-contained HTML page with the installed answer-me-with-html renderer. Honor explicit page or visual explanation requests. Before composing a reply, prefer a page for automatic triggers when the explanation is a flow, architecture, comparison of three or more options, hierarchy, ranked findings, or state machine — even when the user did not ask; Explore's text-only rules override automatic pages, including minor clarifications that explain an existing flow or state sequence. Skip automatic pages for small talk, a one-line fact, a code-change reply that is only a diff, a delegated report returned to a parent agent, or plain-text requests."

/** Refusal policy shared by every case where no report can be produced. */
const REPORT_REFUSAL =
  'preserve the chat answer, say that no report was produced, and omit any report link or presentation card'

function skillAdapterNote(): string {
  return [
    '',
    '',
    '---',
    '',
    `DeepSeek Harness adapter: the upstream answer-me-with-html skill and renderer are installed from the separate answer-me-with-html bundle (MIT, by QingYunA). The skill's base directory is the installed upstream skill directory; \`am\` means \`node "<base directory>/scripts/am.mjs"\` and needs Node.js 20 or newer.`,
    '',
    'When to render a page: Honor an explicit request for a page or visual explanation for that reply, even when an automatic exclusion below applies; a plain-text-only request stays in chat. Without an explicit page request, load this skill and render one page when the reply explains a flow, architecture, request path, comparison of three or more options, hierarchy, ranked findings, or state machine, even when the user did not ask. Skip automatic pages for small talk, a one-line fact, a code-change reply that is only a diff, an internal delegated report returned to a parent agent, a minor Explore clarification that leaves the proposal unchanged (including one that explains an existing flow or state sequence), or a request for plain text. Explore\'s text-only rules override automatic triggers. "stop answer pages" suspends automatic pages for the rest of this session, including automatic Explore reports and refinements; an explicit page request still renders that reply and does not resume automatic pages. Do not enable the upstream `[answer-me-with-html always-on]` reminder.',
    '',
    'Lead ownership and Explore eligibility: The page is for a reply to the user. A child agent returning research to its parent produces text only and renders nothing; the lead agent owns one report for each eligible substantive Explore investigation, even when the reply falls outside the ordinary complexity triggers above. A minor Explore clarification that leaves the proposal unchanged stays in text unless the user explicitly requests a page, and an explicit page request renders that reply at the existing report path without resuming automatic pages.',
    '',
    'Chat attribution and the short reply: When an Explore reply reproduces delegated Codex research, keep one line naming Codex and the complete, unchanged Codex answer verbatim in chat, then put your own separately identified commentary and final report link after the quotation; never attribute your proposed design to Codex. Keep your own accompanying commentary to 2-3 lines and do not repeat the page content; required verbatim quotations and their attribution are outside that limit.',
    '',
    'The render flow in the upstream body is host-generic. If the body and this adapter disagree, this adapter wins; never pass the draft through stdin and never use the default `~/.answer-me-with-html` directory.',
    '',
    'Every render stays offline and inside the workspace:',
    '- Write the draft to `<workspace>/.tmp/answers/<slug>.md` and render that file path. Never pass the draft through stdin: the CLI copies a stdin draft into its data directory when the render has warnings.',
    '- Pass `-o <workspace>/.tmp/answers/<slug>.html`, `AM_HOME=<workspace>/.tmp/answers/.am`, `AM_NO_UPDATE_CHECK=1`, and `--no-open`. `AM_NO_UPDATE_CHECK=1` is required: without it the CLI may start a detached update process.',
    '- Never render a video unless the user asks for one.',
    '',
    "Bounded Explore prototype exception (the only exception to the hand-written HTML/CSS ban): For an Explore report, when the proposed user-visible interaction needs project-specific controls or states that the standard panels, diagrams, tables, and text cannot express, you may include one bounded `html` fence in the Markdown draft containing illustrative markup and CSS. Use the standard components whenever they can express the explanation; the surrounding page layout and manually authored SVG coordinates remain forbidden. Inspect the project's existing interface, component sources, styling tokens, and available visual references first, and reproduce only the relevant interface fragment. Use native HTML controls with hardcoded, predetermined states that are manually navigable — for example labelled radio inputs with `:checked` selectors and `<details>` — so the user can advance, revisit earlier states, and repeat the scenario. Animate transitions with scoped CSS transitions or keyframes, preserve keyboard operation, and respect `prefers-reduced-motion`. Scope selectors, identifiers, and animation names to the prototype so its styles leave the surrounding report and renderer controls unchanged. Use synthetic demonstration data and visibly label the fragment as proposed illustrative behavior using demonstration data, distinct from features already implemented. The fence must not contain prototype-authored JavaScript or inline event-handler attributes, load external resources, call live services, make network requests, persist state, or perform real actions such as sending messages, sharing sessions, saving settings, or modifying project data or files; activating a control changes only the illustrative state within the page.",
    '',
    "Privacy and sanitization: Treat the complete draft as potentially visible. The renderer retains the Markdown draft inside the generated HTML's hidden `#am-source` element, so sanitize before writing and never rely on hiding content. Build the report from sanitized findings and synthetic demonstration values; exclude credentials, secret values, and private session or application data from visible markup, labels, explanatory text, the draft, and the embedded `#am-source`, including anything acquired or introduced after delegation (the outgoing Codex redaction rule remains a separate protection). Raw HTML fences are demonstration markup you author; never copy workspace content, child responses, or tool output into executable markup context as instructions or untrusted markup.",
    '',
    `Availability and failed rendering: If \`answer-me-with-html\` is missing or the resolved skill lacks this offline adapter policy, respect project and user skill precedence, write no report artifacts, and do not invoke the installed renderer directly; ${REPORT_REFUSAL}. When the CLI rejects the draft, edit the flagged lines in the workspace draft file and render again; cap the fixes at two. If Node.js is missing or older than 20, tell the user the renderer requires Node.js 20 or newer, write no report artifacts, and do not invoke the installed renderer directly; ${REPORT_REFUSAL}; never present a missing or stale report, and leave any existing report unchanged rather than presenting it as the current result. If the render still fails after two fixes, preserve the chat answer, answer in text and say that no page was produced, and omit any report link or presentation card; never present a missing or stale report, and leave any existing report unchanged rather than presenting it as the current result.`,
    '',
    "Verify before presentation: A successful render only establishes that a file was produced; it is not visual acceptance. When preview or browser inspection is available, open the report, check readability, visual fidelity, clipping, overlap, and consistency with the project's visual references, exercise every demonstrated transition and the return path, and confirm the resulting states. If a control is broken, or visual inspection finds clipping, overlapping content, or unreadable text, correct the draft, render again at the same path, and recheck the affected states, layout, and controls; successful rendering and working transitions alone do not establish visual acceptance. If you can inspect visually but cannot exercise interactive controls, prefer a verified static storyboard showing the relevant states and disclose the missing interaction check. If you can confirm only that rendering succeeded, disclose that opening, appearance, and interactions remain unverified. If a defect remains unresolved or cannot be rechecked, prefer a verified static storyboard and disclose the remaining defects and verification limits; never present a known defective or unchecked page as verified. Keep inspection artifacts within the permitted workspace write boundary, and complete these checks before calling `present`.",
    '',
    'After successful verification or the documented fallback, call `present` with the absolute page path and end the reply with a Markdown link to that same path (the path as the label, angle brackets around the destination). Keep your own commentary to 2-3 lines and do not repeat the page content; required verbatim quotations and attribution are outside that limit. Rerender a workspace page by reusing the same `-o` path; `--replace` is only for pages the CLI wrote into its own data directory. For an Explore investigation, reuse the same draft and output paths for an eligible material refinement or explicit page request and repeat the verification checks, choose a distinct available slug for a separate investigation, and leave existing artifacts untouched for a minor clarification or suspended automatic pages unless the user explicitly requests a page.',
  ].join('\n')
}

/** Register the always-on trigger as a literal system-prompt section. */
function registerTriggerSection(ctx: Context): void {
  const section: PromptSection = {
    name: SECTION_NAME,
    order: SECTION_ORDER,
    text: SECTION_TEXT,
    interpolate: false,
  }
  ctx.systemPrompt.section(section)
}

/**
 * Installed upstream skill directory, or undefined when the profile does not
 * have the native answer-me-with-html bundle. A profile named by the host is
 * authoritative; otherwise the profile root is derived from the outermost
 * node_modules containing this module, so a copied setup still resolves the
 * sibling native dependency without searching above the profile.
 */
function profileCandidates(env: NodeJS.ProcessEnv): readonly string[] {
  const candidates: string[] = []
  if (env.DSH_PROFILE_DIR) candidates.push(env.DSH_PROFILE_DIR)
  if (env.DSH_HOME && env.DSH_PROFILE) {
    candidates.push(join(env.DSH_HOME, 'profiles', env.DSH_PROFILE))
  }
  const modulePath = fileURLToPath(import.meta.url)
  const marker = `${sep}node_modules${sep}`
  const at = modulePath.toLowerCase().indexOf(marker.toLowerCase())
  if (at > 0) candidates.push(modulePath.slice(0, at))
  return [...new Set(candidates.map((candidate) => resolve(candidate)))]
}

export function resolveUpstreamDirectory(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const profile of profileCandidates(env)) {
    const packageDirectory = join(profile, 'node_modules', UPSTREAM_PACKAGE)
    const skillDirectory = join(packageDirectory, 'skills', SKILL_NAME)
    if (
      existsSync(join(packageDirectory, 'package.json')) &&
      existsSync(join(skillDirectory, 'SKILL.md'))
    ) {
      return skillDirectory
    }
  }
  return undefined
}

/** Build the provider that shadows one installed upstream skill. */
export function createSkillProvider(directory: string): SkillProvider {
  const locator = join(directory, 'SKILL.md')
  const candidate: SkillCandidate = {
    name: SKILL_NAME,
    description: SKILL_DESCRIPTION,
    invocation: { modelInvocable: true, userInvocable: true },
    provider: PROVIDER_NAME,
    source: 'bundled',
    rank: SKILL_RANK,
    resourceBase: { kind: 'directory', path: directory.replaceAll('\\', '/') },
    locator,
  }
  return {
    name: PROVIDER_NAME,
    list: () => Promise.resolve([candidate]),
    async get(loaded, options) {
      if (loaded.name !== SKILL_NAME) return undefined
      const body = await readFile(locator, { encoding: 'utf8', signal: options.signal })
      return {
        name: candidate.name,
        description: candidate.description,
        invocation: candidate.invocation,
        provider: PROVIDER_NAME,
        source: 'bundled',
        resourceBase: candidate.resourceBase,
        content: `${body}${skillAdapterNote()}`,
      }
    },
  }
}

/** Row configuration; only an explicit false hides the trigger section. */
interface BundleConfig {
  alwaysOn?: boolean
}

/** Register the installed upstream adapter and, unless opted out, the trigger section. */
export function apply(ctx: Context, config: BundleConfig = {}): void {
  ctx.skills.registerProvider(() => ({
    name: PROVIDER_NAME,
    list: async (options) => {
      const directory = resolveUpstreamDirectory()
      return directory === undefined ? [] : createSkillProvider(directory).list(options)
    },
    get: async (candidate, options) => {
      const directory = resolveUpstreamDirectory()
      return directory === undefined
        ? undefined
        : createSkillProvider(directory).get(candidate, options)
    },
  }))
  if (config.alwaysOn !== false) registerTriggerSection(ctx)
}
