import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { SkillCandidate, SkillProvider } from '@deepseek-ai/dsh-skill'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { collectEvidence, type SessionQuery, serializeDigest } from './evidence.js'

/**
 * Session-retro plugin: registers the opt-in `session-retro` skill and one
 * on-demand evidence tool. Registration starts no scan, timer, GitHub call, or
 * always-on prompt contribution. The tool reads only when it is invoked.
 */

/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-session-retro'

/** Services the registrations depend on. */
export const inject = ['sessionQuery', 'skills', 'tools']

/** Skill name advertised in the catalog and loaded on demand. */
const SKILL_NAME = 'session-retro'

/** Skill provider name unique inside the global skill layer. */
const PROVIDER_NAME = 'dsh-studio-session-retro'

/** Evidence tool the skill invokes once per window. */
export const EVIDENCE_TOOL = 'session_retro_evidence'

/** Evidence window length: a session must be idle this long before it is eligible. */
const IDLE_WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * `BUNDLED_SKILL_RANK` from `@deepseek-ai/dsh-skill@0.2.2-rc.2`, hardcoded
 * because the plugin intentionally imports no DSH package at runtime.
 */
const BUNDLED_SKILL_RANK = 600

/** Catalog text; a test keeps it identical to the asset's frontmatter. */
const SKILL_DESCRIPTION =
  'Session retrospective: turns evidence from completed repository sessions into durable, testable process improvement issues. Opt-in weekly; one bounded Host digest, one synthesis, at most three new issues per window. Needs the gh CLI and the OpenSpec CLI.'

const assetsDirectory = fileURLToPath(new URL('../assets/session-retro', import.meta.url))
const skillFile = join(assetsDirectory, 'SKILL.md')

const invocation = { modelInvocable: true, userInvocable: true }

function skillAdapterNote(): string {
  return [
    '',
    '',
    '---',
    '',
    'DeepSeek Harness adapter: this skill ships inside @dsh-studio/plugin-session-retro as first-party guidance for this Harness; it is not pinned upstream text. It runs `gh`, the `openspec` CLI, and `scripts/session-retro.ts` from the verified checkout.',
  ].join('\n')
}

/** Build the provider that lists one candidate and reads its body on demand. */
function createSkillProvider(note: string): SkillProvider {
  const candidate: SkillCandidate = {
    name: SKILL_NAME,
    description: SKILL_DESCRIPTION,
    invocation,
    provider: PROVIDER_NAME,
    source: 'bundled',
    resourceBase: { kind: 'directory', path: assetsDirectory.replaceAll('\\', '/') },
    rank: BUNDLED_SKILL_RANK,
    locator: skillFile,
  }
  return {
    name: PROVIDER_NAME,
    list: () => Promise.resolve([candidate]),
    async get(loaded, options) {
      if (loaded.name !== SKILL_NAME) return undefined
      const body = await readFile(skillFile, { encoding: 'utf8', signal: options.signal })
      return {
        name: SKILL_NAME,
        description: SKILL_DESCRIPTION,
        invocation,
        provider: PROVIDER_NAME,
        source: 'bundled',
        resourceBase: candidate.resourceBase,
        content: `${body}${note}`,
      }
    },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Parse one optional ISO timestamp argument. */
function isoArgument(args: Record<string, unknown>, field: string): number | undefined {
  const value = args[field]
  if (value === undefined) return undefined
  const parsed = typeof value === 'string' ? Date.parse(value) : Number.NaN
  if (Number.isNaN(parsed)) {
    throw new Error(`session-retro: "${field}" must be an ISO 8601 timestamp`)
  }
  return parsed
}

/** Read the processed-position map; every value is a non-negative integer. */
function processedArgument(args: Record<string, unknown>): Record<string, number> | undefined {
  const value = args.processed
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new Error('session-retro: "processed" must be an object')
  const processed: Record<string, number> = {}
  for (const [session, seq] of Object.entries(value)) {
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) {
      throw new Error('session-retro: every "processed" value must be a non-negative integer')
    }
    processed[session] = seq
  }
  return processed
}

/** The verified checkout this call reads records from. */
function workspaceOf(exec: ToolRunContext): string {
  const agent = exec.agent as unknown as { session?: { header?: { cwd?: string } } } | undefined
  const cwd = agent?.session?.header?.cwd
  return typeof cwd === 'string' && cwd.trim() !== '' ? cwd : process.cwd()
}

const OUTPUT = {
  schema: {
    type: 'object',
    properties: { digest: { type: 'string' }, processed: { type: 'string' } },
    required: ['digest', 'processed'],
    additionalProperties: false,
  },
  render: (_args: unknown, value: unknown) => {
    const output = isRecord(value) ? value : {}
    const digest = typeof output.digest === 'string' ? output.digest : String(value)
    const blocks = [{ type: 'text' as const, text: digest }]
    if (typeof output.processed === 'string') {
      blocks.push({
        type: 'text' as const,
        text: `processed (write into the plan):\n${output.processed}`,
      })
    }
    return blocks
  },
} satisfies ToolDefinition['output']

/**
 * Build the one evidence tool. It is a thin wrapper over `collectEvidence`, so
 * the tool schema and the digest fields stay the documented contract.
 */
export function buildEvidenceTool(query: () => SessionQuery): ToolDefinition {
  return {
    name: EVIDENCE_TOOL,
    description:
      'Collect the bounded evidence digest for one session-retrospective window. Returns session coverage counters, direct owner-message excerpts (redacted and truncated), tool-error counts, review-finding classes with bounded examples, checkpoints, change context, coverage gaps, and the event positions to write into the plan. Never returns a transcript. Call once per window; do not call it during registration.',
    parameters: {
      type: 'object',
      properties: {
        since: {
          type: 'string',
          description:
            'Inclusive lower eligibility cutoff as ISO 8601 (the previous window upper cutoff). Omit on the first run to cover retained history.',
        },
        until: {
          type: 'string',
          description:
            'Exclusive upper eligibility cutoff as ISO 8601 (run time minus 24 hours). Omit only for a manual probe.',
        },
        processed: {
          type: 'object',
          description:
            'Per-session highest already-examined event seq, copied from the previous digest.',
          additionalProperties: { type: 'number' },
        },
      },
      additionalProperties: false,
    },
    output: OUTPUT,
    execute: async (args, exec) => {
      if (!isRecord(args)) throw new Error('session-retro: arguments must be an object')
      const since = isoArgument(args, 'since')
      const until = isoArgument(args, 'until') ?? Date.now() - IDLE_WINDOW_MS
      const processed = processedArgument(args)
      const evidence = await collectEvidence(query(), {
        repoRoot: workspaceOf(exec),
        until,
        ...(since === undefined ? {} : { since }),
        ...(processed === undefined ? {} : { processed }),
      })
      return {
        digest: serializeDigest(evidence.digest),
        processed: JSON.stringify(evidence.processed, null, 2),
      }
    },
  }
}

/** Register the on-demand skill and evidence tool; no scan runs at registration. */
export function apply(ctx: Context): void {
  ctx.skills.registerProvider(() => createSkillProvider(skillAdapterNote()))
  ctx.tools.register(buildEvidenceTool(() => ctx.sessionQuery))
}
