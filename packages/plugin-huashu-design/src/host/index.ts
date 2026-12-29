import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { SkillCandidate, SkillProvider } from '@deepseek-ai/dsh-skill'
import type { PromptSection } from '@deepseek-ai/dsh-system-prompt'

/**
 * English catalog entry for the pinned third-party `huashu-design` skill.
 *
 * The upstream package is Chinese-only: the description in its SKILL.md
 * frontmatter is the catalog line, and its trigger words are Chinese, so an
 * English or Russian request does not route to it. This provider supplies an
 * English description and English trigger words, and loads the installed
 * upstream body unchanged with a separate English working-language directive
 * appended.
 *
 * It ships no upstream bytes. The package is read from the profile at runtime,
 * and the entry disappears when that package is absent, so the installer's
 * pinned fetch stays the only source of the skill.
 */

export const name = '@dsh-studio/plugin-huashu-design'

export const inject = ['skills', 'systemPrompt']

/** Skill name the upstream package declares and this provider replaces in the catalog. */
const SKILL_NAME = 'huashu-design'

/** Provider name unique inside the global skill layer. */
const PROVIDER_NAME = 'dsh-studio-huashu-design'

/**
 * Rank between a user skill (`USER_AGENTS_RANK` 500 in the filesystem provider)
 * and the bundled root (`BUNDLED_SKILL_RANK` 600): a local copy of the skill
 * still wins, while the upstream bundled candidate is shadowed.
 */
const SKILL_RANK = 550

/** Upstream package name, resolved from the profile that installed it. */
const UPSTREAM_PACKAGE = 'huashu-design'

const INTERFACE_RULE_NAME = 'dsh-studio:huashu-design'
const INTERFACE_RULE_ORDER = 150

/** The compact always-on rule; detailed workflow guidance loads with the skill. */
const INTERFACE_RULE = [
  'For any interface work, apply the interface contract.',
  "Follow Don't Make Me Think: the user must see where they are, the obvious next action,",
  'what happened, and how to recover, without decoding the system.',
  'Any UX-affecting change needs at least three complete, product-native journey variants shown to and chosen by the user before implementation.',
  'Keep the UI aligned and consistent with the product, with no stray details.',
  'Inspect the finished UI and path in use; fix visible defects and avoidable friction before presenting or shipping.',
  'Load `huashu-design` when available for the full journey-first workflow.',
  'Say "stop interface rules" to suspend this rule for the session.',
].join('\n')

/**
 * English description mirroring the upstream v3.5.0 frontmatter: its scope and
 * its trigger words. Keep it in step with the pinned upstream version.
 */
export const DESCRIPTION =
  "Huashu Design — HTML-native design methods and prototypes: high-fidelity prototypes, slide decks, animation and video, infographics, and expert design review. Every new design first drafts three directions for the user to choose (a named style or brand is no exemption), then executes the chosen one. Use it for the DSH interface contract on any interface work, including a small change to an existing product interface; the contract requires one journey, at least three complete variants chosen by the user, Don't Make Me Think and pixel-perfect product consistency. Its HTML deliverables are prototypes, not production apps or services that need a backend. Triggers: build a prototype, app prototype, mini-program, App Store artwork or store screenshots, deck, slides, animation, design style, review this design, build an HTML page, UI mockup, export MP4 or GIF, make it look good."

/** Appended after the upstream body, which stays exactly as written. */
export const ADAPTER_NOTE = [
  '',
  '',
  '---',
  '',
  "DeepSeek Harness adapter: the upstream instruction in this skill is written in Chinese and remains the authority for the work. Talk to the user in the user's own language, and write the deliverable's own copy in English unless the user asks for another language. Relative paths in the instruction resolve against this skill's base directory, which holds the upstream `references/`, `assets/`, and `scripts/`.",
].join('\n')

/** Plugin-owned DSH interface contract, appended after the language directive. */
export const INTERFACE_CONTRACT = [
  '',
  '',
  '---',
  '',
  '## DSH interface contract',
  '',
  'This contract applies to interface work in DSH. Where it is stricter than the upstream design method, this contract wins; the upstream manual above remains the design-method source and its bytes are unchanged.',
  '',
  '- **One journey first.** Write one user story as a user journey: actor, goal, entry point, every step and its visible result, handoffs and waits between people, screens or devices, completion, and failure/recovery. Reuse existing product concepts and verified mechanisms; remove avoidable steps and choices. The story and prototypes are working artifacts, not a new mandatory document or product entity.',
  '- **At least three complete prototypes.** For any change that affects what a user sees, reads, chooses, does or waits for, present at least three complete clickable journey variants before implementation. All three use the same user story, demonstration data and product visual language, and cover the relevant entry, waiting, success, error, cancel and return states. They must differ in journey structure (entry point, order of actions, main screen object, handoff, disclosure or density); colour, shadow or typography restyling alone is not a variant. A small change may scope variants to the affected journey or fragment, but never below three.',
  '- **User selection is mandatory.** Show all variants and let the user choose one before implementation. Never choose for the user, and never start implementation while the choice is pending. Verify feasibility before showing options; prototypes expose only verified mechanisms. One confirmed mechanism does not cancel three interaction variants.',
  '- **Polish is not a new design cycle.** Within the chosen variant, fix spacing, copy, states and alignment without producing a new set of variants. Start a new three-variant cycle only when the proposed interaction itself changes; a material change to the approved journey or UX requires renewed user approval.',
  "- **Don't Make Me Think.** Every state makes the user's location, next action, ongoing state, result and recovery self-evident without decoding terms or system internals. Use the product's words and patterns; no raw IDs, internal jargon, avoidable choices or noise. Waiting differs from success; errors name the cause, preserve input and offer a next step. Keep confirmations needed for safety, accessibility and error explanation.",
  "- **Pixel perfect means product consistency.** Reuse the product's components, tokens, typography, spacing and copy. Align and space every element cleanly; avoid clipping, overlap, foreign decoration and details that do not belong to this product. Check the actual viewport and theme when inspecting, without turning this into a fixed requirement for a matrix of themes and window sizes.",
  '- **Inspect in use and repair before shipping.** Walk the finished UI and user journey as a first-time user, including waits, handoffs and recovery. Fix visible defects and justified simplifications within the approved scope before presenting the work as done or shipping it. Do not hide rough steps by cutting a demo or editing a recording; never present an earlier build as final.',
  "- **Standalone prototypes vs the report.** The three complete clickable prototypes are standalone scratch files (for example under the workspace's `.tmp/answers/` for Explore). An Explore report may show a journey map, screenshots and at most one bounded script-free illustrative embed; that format limit never reduces the three standalone prototypes.",
].join('\n')

/**
 * The installed upstream package directory, or undefined when the profile does
 * not have it. Resolution starts from this module, which is enough for a profile
 * that copied the setup in; a profile that links a checkout keeps this module
 * outside its own tree, so the profile directory — and then the Harness home and
 * profile name — are tried as anchors too.
 */
export function resolveUpstreamDirectory(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const anchors = [import.meta.url]
  if (env.DSH_PROFILE_DIR) anchors.push(join(env.DSH_PROFILE_DIR, 'package.json'))
  if (env.DSH_HOME && env.DSH_PROFILE) {
    anchors.push(join(env.DSH_HOME, 'profiles', env.DSH_PROFILE, 'package.json'))
  }
  for (const anchor of anchors) {
    try {
      return dirname(createRequire(anchor).resolve(`${UPSTREAM_PACKAGE}/package.json`))
    } catch {
      // The next anchor describes the same profile from another side.
    }
  }
  return undefined
}

/** Drop the upstream YAML frontmatter: this provider supplies its own metadata. */
export function stripFrontmatter(text: string): string {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/u, '')
}

/** Build the provider for one installed upstream directory. */
export function createSkillProvider(directory: string): SkillProvider {
  const locator = join(directory, 'SKILL.md')
  const candidate: SkillCandidate = {
    name: SKILL_NAME,
    description: DESCRIPTION,
    invocation: { modelInvocable: true, userInvocable: true },
    source: 'bundled',
    provider: PROVIDER_NAME,
    rank: SKILL_RANK,
    locator,
    resourceBase: { kind: 'directory', path: directory.replaceAll('\\', '/') },
  }
  return {
    name: PROVIDER_NAME,
    list: () => Promise.resolve([candidate]),
    async get(loaded, options) {
      if (loaded.name !== SKILL_NAME) return undefined
      const body = await readFile(locator, { encoding: 'utf8', signal: options.signal })
      return {
        ...candidate,
        content: `${stripFrontmatter(body)}${ADAPTER_NOTE}${INTERFACE_CONTRACT}`,
      }
    },
  }
}

/** Row configuration; only an explicit false hides the interface rule. */
interface BundleConfig {
  alwaysOn?: boolean
}

/** Register the compact interface rule independently of the skill catalog. */
function registerInterfaceRule(ctx: Context): void {
  const section: PromptSection = {
    name: INTERFACE_RULE_NAME,
    order: INTERFACE_RULE_ORDER,
    text: INTERFACE_RULE,
    interpolate: false,
  }
  ctx.systemPrompt.section(section)
}

/** Register the catalog entry and, unless opted out, the always-on interface rule. */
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
  if (config.alwaysOn !== false && ctx.systemPrompt !== undefined) registerInterfaceRule(ctx)
}
