import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { SkillCandidate, SkillProvider } from '@deepseek-ai/dsh-skill'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { appInstallationToken, installationTokenEnv, type SecretReader } from './app-token.js'
import { collectEvidence, type SessionQuery, serializeDigest } from './evidence.js'
import {
  acquirePublisherLock,
  type Command,
  defaultPlanFile,
  main,
  parsePlan,
  pendingSubmissionSnapshotForPlan,
  planIdentity,
  processCommand,
  releaseLock,
  rememberPendingSubmission,
} from './publisher.js'

/**
 * Session-retro plugin: registers the opt-in `session-retro` skill, the
 * on-demand evidence tool, and the bundled publisher tool. Registration starts
 * no scan, timer, GitHub call, or always-on prompt contribution. Both tools act
 * only when invoked.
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

/** The bundled publisher's one entry point: preflight, inventory, or publish. */
export const PUBLISH_TOOL = 'session_retro_publish'

/** Evidence window length: a session must be idle this long before it is eligible. */
const IDLE_WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * `BUNDLED_SKILL_RANK` from `@deepseek-ai/dsh-skill@0.2.2-rc.2`, hardcoded
 * because the plugin intentionally imports no DSH package at runtime.
 */
const BUNDLED_SKILL_RANK = 600

/** Catalog text; a test keeps it identical to the asset's frontmatter. */
const SKILL_DESCRIPTION =
  'Session retrospective: turns evidence from completed repository sessions into durable, testable process improvement issues. Opt-in and scheduled; one bounded Host digest, one synthesis, at most three new issues per window. Needs the gh CLI and the OpenSpec CLI.'

const assetsDirectory = fileURLToPath(new URL('../assets/session-retro', import.meta.url))
const skillFile = join(assetsDirectory, 'SKILL.md')

const invocation = { modelInvocable: true, userInvocable: true }

function skillAdapterNote(): string {
  return [
    '',
    '',
    '---',
    '',
    'DeepSeek Harness adapter: this skill ships inside @dsh-studio/plugin-session-retro as first-party guidance for this Harness; it is not pinned upstream text. It runs `gh`, the `openspec` CLI, and the bundled `session_retro_publish` publisher tool; no repository-local script is required.',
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

/**
 * The optional checkout a call targets. When the retro job runs in another
 * checkout (the backlog automation checkout), the owner's main checkout is
 * passed explicitly so evidence and progress stay there.
 */
function rootArgument(args: Record<string, unknown>): string | undefined {
  const value = args.root
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error('session-retro: "root" must be an absolute checkout path')
  }
  const root = value.trim()
  if (!isAbsolute(root)) {
    throw new Error('session-retro: "root" must be an absolute checkout path')
  }
  return root
}

/**
 * Private positions directory the publication script consumes. The map never
 * rides the model text: it is the one piece of tool state the synthesizing agent
 * does not need to see, and the digest alone is measured against its bound. The
 * path must match the bundled publisher's `PROGRESS_DIRECTORY`.
 */
const POSITIONS_DIRECTORY = join('.dsh', 'session-retro')

/**
 * One positions file per window. Two windows can be pending at once (a manual
 * collection for the next window must not erase the window awaiting
 * publication), so the window bounds name the file and publication finds it by
 * the bounds it stores.
 */
function positionsFile(window: { readonly from: string | null; readonly to: string }): string {
  const id = createHash('sha256')
    .update(`${window.from ?? 'start'}\n${window.to}`)
    .digest('hex')
    .slice(0, 16)
  return join(POSITIONS_DIRECTORY, `positions-${id}.json`)
}

/** Persist this window's event positions for the next run; the plan need not carry them. */
function storePositions(
  root: string,
  window: { readonly from: string | null; readonly to: string },
  processed: Readonly<Record<string, number>>,
): void {
  const relative = positionsFile(window)
  const file = join(root, relative)
  let raw: string | undefined
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error(
        `session-retro: the saved evidence positions could not be read: ${relative} (${error instanceof Error ? error.message : String(error)}); the collection is stopped and the file is unchanged`,
      )
    }
  }
  const existingProcessed: Record<string, number> = {}
  let existingAccepted: { plan: string; processed: Record<string, number> } | undefined
  let incomplete = false
  if (raw !== undefined) {
    let existing: unknown
    try {
      existing = JSON.parse(raw)
    } catch {
      throw new Error(
        `session-retro: the saved evidence positions are unreadable: ${relative}; the collection is stopped and the file is unchanged`,
      )
    }
    if (isRecord(existing) && isRecord(existing.processed)) {
      for (const [session, seq] of Object.entries(existing.processed)) {
        if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) continue
        existingProcessed[session] = seq
      }
    }
    if (isRecord(existing) && isRecord(existing.accepted)) {
      const plan = existing.accepted.plan
      const acceptedProcessed: Record<string, number> = {}
      let valid = typeof plan === 'string' && /^[0-9a-f]{64}$/u.test(plan)
      if (valid && isRecord(existing.accepted.processed)) {
        for (const [session, seq] of Object.entries(existing.accepted.processed)) {
          if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) {
            valid = false
            break
          }
          acceptedProcessed[session] = seq
        }
      } else {
        valid = false
      }
      if (valid && typeof plan === 'string')
        existingAccepted = { plan, processed: acceptedProcessed }
    }
    if (
      existingAccepted === undefined &&
      isRecord(existing) &&
      typeof existing.plan === 'string' &&
      /^[0-9a-f]{64}$/u.test(existing.plan)
    ) {
      existingAccepted = { plan: existing.plan, processed: existingProcessed }
    }
    if (isRecord(existing) && existing.incomplete === true) incomplete = true
  }
  const previousCurrent: Record<string, number> = { ...existingProcessed }
  const lostPrevious = Object.entries(previousCurrent).filter(
    ([session, seq]) => seq > (processed[session] ?? -1),
  )
  let covered: Record<string, number> = {}
  let preservedAccepted: { plan: string; processed: Record<string, number> } | undefined
  if (lostPrevious.length > 0) {
    let savedText: string | undefined
    try {
      savedText = readFileSync(defaultPlanFile(root), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new Error(
          `session-retro: the saved recovery plan could not be read (${error instanceof Error ? error.message : String(error)}); the collection is stopped and the evidence positions are unchanged`,
        )
      }
    }
    if (savedText !== undefined) {
      let saved: ReturnType<typeof parsePlan>
      try {
        saved = parsePlan(savedText)
      } catch (error) {
        throw new Error(
          `session-retro: the saved recovery plan is unreadable (${error instanceof Error ? error.message : String(error)}); the collection is stopped and the evidence positions are unchanged`,
        )
      }
      if (saved.window.from === window.from && saved.window.to === window.to) {
        if (existingAccepted === undefined) {
          // A provisional plan covers only the positions recorded by its own
          // pending submission, never every position from a later collection.
          const pending = pendingSubmissionSnapshotForPlan(root, saved)
          if (pending.found) {
            if (pending.processed !== undefined) {
              covered = { ...pending.processed }
              if (pending.incomplete === true) incomplete = true
            } else {
              // Legacy/Host-read-failure fallback: the submission exists without
              // a snapshot, so the prior collection is its only position record.
              covered = previousCurrent
            }
          }
        } else if (planIdentity(saved) === existingAccepted.plan) {
          covered = existingAccepted.processed
          preservedAccepted = existingAccepted
        }
      }
    }
  } else {
    preservedAccepted = existingAccepted
  }
  const lostUnconfirmed = lostPrevious.some(([session, seq]) => seq > (covered[session] ?? -1))
  if (lostUnconfirmed) incomplete = true
  const merged: Record<string, number> = { ...processed }
  for (const [session, seq] of Object.entries(covered)) {
    merged[session] = Math.max(merged[session] ?? -1, seq)
  }
  try {
    mkdirSync(dirname(file), { recursive: true })
    const temporary = `${file}.${String(process.pid)}.tmp`
    writeFileSync(
      temporary,
      `${JSON.stringify(
        {
          from: window.from,
          to: window.to,
          processed: merged,
          ...(preservedAccepted === undefined ? {} : { accepted: preservedAccepted }),
          ...(incomplete ? { incomplete: true } : {}),
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
    renameSync(temporary, file)
  } catch {
    throw new Error(
      `session-retro: the evidence positions could not be stored in ${relative}; the window cannot be published`,
    )
  }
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
    return [{ type: 'text' as const, text: digest }]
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
      'Collect the bounded evidence digest for one session-retrospective window. Returns session coverage counters, direct owner-message excerpts (redacted and truncated), tool-error counts, review-finding classes with bounded examples, checkpoints, change context, and coverage gaps. Stores the event positions for the next run privately, outside the model text; the bundled publisher consumes them. Never returns a transcript. Call once per window; do not call it during registration.',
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
        root: {
          type: 'string',
          description:
            'Absolute path of the checkout to read evidence from. Omit in an ordinary session; the backlog retro job passes the owner main checkout, because the job itself runs in the automation checkout.',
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
      const root = rootArgument(args) ?? workspaceOf(exec)
      const evidence = await collectEvidence(query(), {
        repoRoot: root,
        until,
        ...(since === undefined ? {} : { since }),
        ...(processed === undefined ? {} : { processed }),
      })
      storePositions(root, evidence.digest.window, evidence.processed)
      return {
        digest: serializeDigest(evidence.digest),
        processed: JSON.stringify(evidence.processed, null, 2),
      }
    },
  }
}

/** The publisher's one output declaration: the parsed JSON it printed. */
const PUBLISH_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args: unknown, value: unknown) => [
    { type: 'text' as const, text: JSON.stringify(value, null, 2) },
  ],
} satisfies ToolDefinition['output']

/** Largest plan the model may hand to the publisher in one call. */
const MAX_PLAN_BYTES = 256 * 1024

export interface PublishToolDeps {
  readonly resolveRoot: (exec: ToolRunContext) => string
  /** Test seam for the `gh`/`openspec` process launcher; production spawns in the root. */
  readonly command?: Command
  readonly now?: () => number
  /**
   * Mint the GitHub App installation token for one call. An automatic
   * publication is refused when this is absent or throws, so the owner's
   * stored login can never author a retro write.
   */
  readonly token?: (root: string) => Promise<string>
}

/** Mint the token or refuse the call with one remedy; no fallback identity exists. */
async function installationToken(deps: PublishToolDeps, root: string): Promise<string> {
  if (deps.token === undefined) {
    throw new Error(
      'session-retro: the GitHub App installation token is unavailable: configure app.appId and app.installationId in .dsh/backlog.json and store the private key in its profile secret',
    )
  }
  try {
    return await deps.token(root)
  } catch (error) {
    throw new Error(
      `session-retro: the GitHub App installation token could not be obtained (${error instanceof Error ? error.message : String(error)}); the publication is refused`,
    )
  }
}

/** Run one publisher mode and return the JSON it printed; a non-zero exit throws its remedy. */
async function runPublisher(
  deps: PublishToolDeps,
  root: string,
  mode: 'preflight' | 'inventory' | 'publish',
  argv: readonly string[],
  options: { readonly lockHeld?: boolean; readonly token?: string } = {},
): Promise<unknown> {
  const token = options.token ?? (await installationToken(deps, root))
  const output: string[] = []
  const errors: string[] = []
  const code = main([...argv], {
    root,
    out: (line) => output.push(line),
    err: (line) => errors.push(line),
    // The CLI runs in the target checkout; a Host tool may run anywhere, so
    // every gh and openspec call is bound to the root and the app token
    // explicitly.
    command: deps.command ?? processCommand(root),
    env: installationTokenEnv(token),
    ...(deps.now === undefined ? {} : { now: deps.now() }),
    ...(options.lockHeld === true ? { lockHeld: true } : {}),
  })
  if (code !== 0) {
    throw new Error(
      errors.join('\n').trim() ||
        `session-retro: the publisher ${mode} failed with exit ${String(code)}`,
    )
  }
  try {
    return JSON.parse(output.join('\n').trim())
  } catch {
    throw new Error(`session-retro: the publisher ${mode} returned unreadable output`)
  }
}

/** Replace one private file atomically; a per-call temp name keeps two calls apart. */
function replaceFile(file: string, text: string): void {
  const temporary = `${file}.${String(process.pid)}.${randomUUID()}.tmp`
  writeFileSync(temporary, text, 'utf8')
  renameSync(temporary, file)
}

/** Whether two plan texts target the same frozen window; malformed plans are not accepted as prior state. */
function samePlanWindow(prior: string, submitted: string): boolean {
  try {
    const left: unknown = JSON.parse(prior)
    const right: unknown = JSON.parse(submitted)
    if (!isRecord(left) || !isRecord(right)) return false
    const a = isRecord(left.window) ? left.window : undefined
    const b = isRecord(right.window) ? right.window : undefined
    return (
      a !== undefined &&
      b !== undefined &&
      (a.from ?? null) === (b.from ?? null) &&
      typeof a.to === 'string' &&
      a.to === b.to
    )
  } catch {
    return false
  }
}

/**
 * Build the bundled publisher tool. It carries the checked publisher into the
 * bundle, so a checkout outside this repository never needs a copied script;
 * `gh` and `openspec` run in the target checkout.
 */
export function buildPublishTool(deps: PublishToolDeps): ToolDefinition {
  return {
    name: PUBLISH_TOOL,
    description:
      'Run the bundled session-retrospective publisher: "preflight" verifies the repository, gh auth, OpenSpec root, and retro labels and freezes the window; "inventory" reads every open and closed issue; "publish" applies one plan with read-back and commits the window. It writes no tracked file and targets the checkout reported by gh repo view. Pass "root" when the session runs in another checkout: the owner main checkout holds the progress.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['preflight', 'inventory', 'publish'],
          description: 'Which publisher mode to run.',
        },
        root: {
          type: 'string',
          description:
            'Absolute checkout to run the publisher in. Omit in an ordinary session; the backlog retro job passes the owner main checkout.',
        },
        plan: {
          type: 'string',
          description:
            'The complete plan JSON for "publish". The tool writes it to the private .dsh/session-retro plan file and the publisher deletes it after a successful publication.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: PUBLISH_OUTPUT,
    execute: async (args, exec) => {
      if (!isRecord(args)) throw new Error('session-retro: arguments must be an object')
      const action = args.action
      if (action !== 'preflight' && action !== 'inventory' && action !== 'publish') {
        throw new Error('session-retro: "action" must be preflight, inventory, or publish')
      }
      const root = rootArgument(args) ?? deps.resolveRoot(exec)
      const argv = [action, '--json']
      if (action === 'publish') {
        const plan = typeof args.plan === 'string' ? args.plan : ''
        if (plan.trim() === '') {
          throw new Error('session-retro: "publish" needs the complete "plan" JSON')
        }
        if (Buffer.byteLength(plan, 'utf8') > MAX_PLAN_BYTES) {
          throw new Error(
            `session-retro: the plan exceeds ${String(MAX_PLAN_BYTES)} bytes; split the window instead`,
          )
        }
        // Stage the submission beside the saved plan under a per-call name: two
        // concurrent publishes must never share an incoming file, or one call's
        // plan can be validated and committed for the other.
        const file = defaultPlanFile(root)
        const text = plan.endsWith('\n') ? plan : `${plan}\n`
        mkdirSync(dirname(file), { recursive: true })
        const incoming = `${file}.${String(process.pid)}.${randomUUID()}.incoming`
        writeFileSync(incoming, text, 'utf8')
        let lock: string | undefined
        try {
          lock = await acquirePublisherLock(root, deps.now?.() ?? Date.now())
          // Persist the submission before the token mint; the accepted plan at
          // plan.json stays untouched, and the pending copy is retried by the
          // publisher even if only preflight checks can run.
          const current = rememberPendingSubmission(root, text, deps.now?.() ?? Date.now())
          const prior = existsSync(file) ? readFileSync(file, 'utf8') : undefined
          let token: string
          try {
            token = await installationToken(deps, root)
          } catch (error) {
            // Preserve a provisional first plan when there is no current accepted copy.
            if (current && (prior === undefined || !samePlanWindow(prior, text))) {
              replaceFile(file, text)
            }
            throw error
          }
          argv.push('--plan', incoming)
          return await runPublisher(deps, root, action, argv, { lockHeld: true, token })
        } finally {
          if (lock !== undefined) releaseLock(lock)
          rmSync(incoming, { force: true })
        }
      }
      return runPublisher(deps, root, action, argv)
    },
  }
}

/** Read the profile credentials service lazily; the tool acts only when invoked. */
function secretReader(ctx: Context): SecretReader | undefined {
  try {
    const get = (ctx as unknown as { get?: (name: string) => unknown }).get
    return typeof get === 'function' ? (get.call(ctx, 'credentials') as SecretReader) : undefined
  } catch {
    return undefined
  }
}

/** Register the on-demand skill and the two tools; no scan runs at registration. */
export function apply(ctx: Context): void {
  ctx.skills.registerProvider(() => createSkillProvider(skillAdapterNote()))
  ctx.tools.register(buildEvidenceTool(() => ctx.sessionQuery))
  ctx.tools.register(
    buildPublishTool({
      resolveRoot: workspaceOf,
      token: (root) => appInstallationToken(root, secretReader(ctx)),
    }),
  )
}
