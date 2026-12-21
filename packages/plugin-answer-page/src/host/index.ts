import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { SkillCandidate, SkillProvider } from '@deepseek-ai/dsh-skill'
import type { PromptSection } from '@deepseek-ai/dsh-system-prompt'

/**
 * Answer-page plugin: registers the pinned answer-me-with-html skill as one
 * on-demand catalog entry and one short always-on trigger section. The vendored
 * skill directory is the resource base, so the body's
 * `${CLAUDE_SKILL_DIR}/scripts/am.mjs` resolves to the vendored renderer. There
 * is no tool and no Client half; the section only decides when to load the skill.
 */

/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-answer-page'

/** Services the registration depends on. */
export const inject = ['skills', 'systemPrompt']

/** Skill name advertised in the catalog and loaded on demand. */
const SKILL_NAME = 'answer-me-with-html'

/** Skill provider name unique inside the global skill layer. */
const PROVIDER_NAME = 'dsh-studio-answer-page'

/** Prompt-section name unique inside the system-prompt registry. */
const SECTION_NAME = 'dsh-studio:answer-page'

/** After Serena (130): the trigger is read when the reply is composed. */
const SECTION_ORDER = 140

/**
 * The decision gate, not the render recipe: paths, flags, and presentation stay
 * in the skill body and adapter note.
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
 * `BUNDLED_SKILL_RANK` from `@deepseek-ai/dsh-skill@0.2.1-rc.3`, hardcoded
 * because the plugin intentionally imports no DSH package at runtime.
 */
const BUNDLED_SKILL_RANK = 600

/**
 * Catalog description owned by this repository. The upstream prompt tells the
 * model to use the skill liberally; this line advertises the proactive bar
 * while keeping the simple-answer exclusions and the no-always-on boundary.
 */
const SKILL_DESCRIPTION =
  "Render an answer as one self-contained HTML page with the bundled offline renderer. Honor explicit page or visual explanation requests. Before composing a reply, prefer a page for automatic triggers when the explanation is a flow, architecture, comparison of three or more options, hierarchy, ranked findings, or state machine — even when the user did not ask; Explore's text-only rules override automatic pages, including minor clarifications that explain an existing flow or state sequence. Skip automatic pages for small talk, a one-line fact, a code-change reply that is only a diff, a delegated report returned to a parent agent, or plain-text requests."

/** Package-relative record paths the runtime needs from the provenance lock. */
const SKILL_RECORD = 'assets/answer-me-with-html/SKILL.md'
const CLI_RECORD = 'assets/answer-me-with-html/scripts/am.mjs'

const packageDirectory = resolve(fileURLToPath(new URL('..', import.meta.url)))

interface UpstreamIdentity {
  repository: string
  version: string
  tag: string
  commit: string
}

/** One vendored file's provenance entry. */
export interface AnswerPageFileRecord {
  path: string
  bytes: number
  sha256: string
}

/** Subset of the provenance lock the runtime needs. */
interface AnswerPageLock {
  upstream: UpstreamIdentity
  skill: { name: string }
  files: AnswerPageFileRecord[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${name}: ${field} must be a non-empty string`)
  }
  return value
}

function requireCount(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name}: ${field} must be a non-negative integer`)
  }
  return value
}

function requireHash(value: unknown, field: string): string {
  const hash = requireString(value, field)
  if (!/^[0-9a-f]{64}$/u.test(hash)) {
    throw new Error(`${name}: ${field} must be a lowercase hex SHA-256`)
  }
  return hash
}

/** Read and validate the provenance lock that describes the pinned upstream state. */
function readAnswerPageLock(directory: string): AnswerPageLock {
  const parsed: unknown = JSON.parse(readFileSync(join(directory, 'answer-page.lock.json'), 'utf8'))
  if (!isRecord(parsed)) throw new Error(`${name}: answer-page.lock.json must be a JSON object`)
  if (!isRecord(parsed.upstream)) {
    throw new Error(`${name}: answer-page.lock.json is missing upstream`)
  }
  if (!isRecord(parsed.skill)) throw new Error(`${name}: answer-page.lock.json is missing skill`)
  if (!Array.isArray(parsed.files)) {
    throw new Error(`${name}: answer-page.lock.json is missing files`)
  }
  const version = requireString(parsed.upstream.version, 'upstream.version')
  const tag = requireString(parsed.upstream.tag, 'upstream.tag')
  const commit = requireString(parsed.upstream.commit, 'upstream.commit')
  if (tag !== `v${version}`) {
    throw new Error(`${name}: upstream.tag "${tag}" must be v${version}`)
  }
  if (!/^[0-9a-f]{40}$/u.test(commit)) {
    throw new Error(`${name}: upstream.commit must be a 40-hex-digit commit, got "${commit}"`)
  }
  const skillName = requireString(parsed.skill.name, 'skill.name')
  if (skillName !== SKILL_NAME) {
    throw new Error(`${name}: expected skill name "${SKILL_NAME}", got "${skillName}"`)
  }
  const seen = new Set<string>()
  const files = parsed.files.map((entry: unknown, index: number) => {
    const at = `files[${index}]`
    if (!isRecord(entry)) throw new Error(`${name}: ${at} must be a JSON object`)
    const path = requireString(entry.path, `${at}.path`)
    if (seen.has(path)) throw new Error(`${name}: duplicate vendored file "${path}"`)
    seen.add(path)
    return {
      path,
      bytes: requireCount(entry.bytes, `${at}.bytes`),
      sha256: requireHash(entry.sha256, `${at}.sha256`),
    }
  })
  for (const required of [SKILL_RECORD, CLI_RECORD]) {
    if (!files.some((file) => file.path === required)) {
      throw new Error(`${name}: proof lock is missing the vendored file "${required}"`)
    }
  }
  return {
    upstream: {
      repository: requireString(parsed.upstream.repository, 'upstream.repository'),
      version,
      tag,
      commit,
    },
    skill: { name: skillName },
    files,
  }
}

function requireFileRecord(lock: AnswerPageLock, path: string): AnswerPageFileRecord {
  const record = lock.files.find((file) => file.path === path)
  if (record === undefined) throw new Error(`${name}: proof lock is missing "${path}"`)
  return record
}

/** Resolve one lock-recorded path, refusing anything outside the package directory. */
function recordFile(directory: string, record: AnswerPageFileRecord): string {
  const file = resolve(directory, record.path)
  if (!file.startsWith(`${resolve(directory)}${sep}`)) {
    throw new Error(`${name}: vendored file "${record.path}" resolves outside the package`)
  }
  return file
}

/**
 * Fail loudly when a vendored file no longer matches its provenance record.
 * Exported so the offline provenance test can prove a corrupted byte fails.
 */
export function assertVendoredBytes(record: AnswerPageFileRecord, content: Uint8Array): void {
  const actual = createHash('sha256').update(content).digest('hex')
  if (content.length !== record.bytes || actual !== record.sha256) {
    throw new Error(
      `${name}: "${record.path}" does not match its provenance record (expected ${record.bytes} bytes ${record.sha256}, got ${content.length} bytes ${actual})`,
    )
  }
}

/** Refusal policy shared by every case where no report can be produced. */
const REPORT_REFUSAL =
  'preserve the chat answer, say that no report was produced, and omit any report link or presentation card'

function skillAdapterNote(lock: AnswerPageLock): string {
  const { upstream } = lock
  return [
    '',
    '',
    '---',
    '',
    `DeepSeek Harness adapter: this skill is packaged from answer-me-with-html ${upstream.version} (${upstream.repository}, MIT, by QingYunA), pinned at ${upstream.tag} (${upstream.commit}). The skill's base directory is the vendored skill directory; \`am\` means \`node "<base directory>/scripts/am.mjs"\` and needs Node.js 20 or newer.`,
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
    `Availability and failed rendering: If \`answer-me-with-html\` is missing or the resolved skill lacks this offline adapter policy, respect project and user skill precedence, write no report artifacts, and do not invoke the packaged renderer directly; ${REPORT_REFUSAL}. When the CLI rejects the draft, edit the flagged lines in the workspace draft file and render again; cap the fixes at two. If Node.js is missing or older than 20, tell the user the renderer requires Node.js 20 or newer, write no report artifacts, and do not invoke the packaged renderer directly; ${REPORT_REFUSAL}; never present a missing or stale report, and leave any existing report unchanged rather than presenting it as the current result. If the render still fails after two fixes, preserve the chat answer, answer in text and say that no page was produced, and omit any report link or presentation card; never present a missing or stale report, and leave any existing report unchanged rather than presenting it as the current result.`,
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

/** Build the provider that lists one candidate and reads its body on demand. */
function createSkillProvider(directory: string, lock: AnswerPageLock): SkillProvider {
  const assetsDirectory = join(directory, 'assets', 'answer-me-with-html')
  const skillFile = join(assetsDirectory, 'SKILL.md')
  const invocation = { modelInvocable: true, userInvocable: true }
  const resourceBase = {
    kind: 'directory' as const,
    path: assetsDirectory.replaceAll('\\', '/'),
  }
  const candidate: SkillCandidate = {
    name: SKILL_NAME,
    description: SKILL_DESCRIPTION,
    invocation,
    provider: PROVIDER_NAME,
    source: 'bundled',
    resourceBase,
    rank: BUNDLED_SKILL_RANK,
    locator: skillFile,
  }
  const skillRecord = requireFileRecord(lock, SKILL_RECORD)
  return {
    name: PROVIDER_NAME,
    list: () => Promise.resolve([candidate]),
    async get(loaded, options) {
      if (loaded.name !== SKILL_NAME) return undefined
      for (const record of lock.files) {
        const content = await readFile(recordFile(directory, record), { signal: options.signal })
        assertVendoredBytes(record, content)
      }
      const body = await readFile(skillFile, { encoding: 'utf8', signal: options.signal })
      assertVendoredBytes(skillRecord, Buffer.from(body, 'utf8'))
      return {
        name: candidate.name,
        description: candidate.description,
        invocation,
        provider: PROVIDER_NAME,
        source: 'bundled',
        resourceBase,
        content: `${body}${skillAdapterNote(lock)}`,
      }
    },
  }
}

/**
 * Register the pinned skill from one package directory. The lock shape, pin,
 * required records, and the bytes of every lock-listed vendored file are
 * checked here, so a tampered renderer fails the plugin load; the skill body is
 * re-checked when it is loaded. Exported so the provider lifecycle test can
 * drive a fixture package without touching the shipped assets.
 */
export function registerAnswerPage(ctx: Context, directory: string): void {
  const packageDir = resolve(directory)
  const lock = readAnswerPageLock(packageDir)
  for (const record of lock.files) {
    const file = recordFile(packageDir, record)
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`${name}: proof lock lists the missing vendored file "${record.path}"`)
    }
    assertVendoredBytes(record, readFileSync(file))
  }
  ctx.skills.registerProvider(() => createSkillProvider(packageDir, lock))
}

/** Row configuration; only an explicit false hides the trigger section. */
interface BundleConfig {
  alwaysOn?: boolean
}

/**
 * Register the skill and, unless the row configures `alwaysOn: false`, the
 * always-on trigger section.
 */
export function apply(ctx: Context, config: BundleConfig = {}): void {
  registerAnswerPage(ctx, packageDirectory)
  if (config.alwaysOn !== false) registerTriggerSection(ctx)
}
