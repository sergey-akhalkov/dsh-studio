import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { SkillCandidate, SkillProvider } from '@deepseek-ai/dsh-skill'
import type { PromptSection } from '@deepseek-ai/dsh-system-prompt'

/**
 * Working-principles plugin: registers a first-party working contract as an
 * always-on system-prompt section and lists on-demand skills beside it.
 *
 * Both contributions read the vendored assets that ship inside the package, so
 * installation, catalog listing, and prompt assembly never touch the network.
 */

/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-working-principles'

/** Services both registrations depend on. */
export const inject = ['skills', 'systemPrompt']

/** Skill provider name unique inside the global skill layer. */
const PROVIDER_NAME = 'dsh-studio-working-principles'

/**
 * `BUNDLED_SKILL_RANK` from `@deepseek-ai/dsh-skill@0.2.1-rc.3`, hardcoded
 * because the plugin intentionally imports no DSH package at runtime.
 */
const BUNDLED_SKILL_RANK = 600

/** Namespaced prompt-section name, unique inside the system-prompt registry. */
const SECTION_NAME = 'dsh-studio:working-principles'

/** Prompt variable carrying the effective assumption policy. */
export const DEFAULT_ON_PENDING_VARIABLE = 'goal_default_on_pending'

/** Prompt variable carrying the effective goal creation policy. */
export const GOAL_CREATION_VARIABLE = 'goal_creation_policy'

/** Prompt variable carrying the pending-question and blocker policy for the mounted stack. */
export const GOAL_PENDING_POLICY_VARIABLE = 'goal_pending_policy'

/** Prompt variable carrying the completion and block-review policy for the mounted stack. */
export const GOAL_COMPLETION_POLICY_VARIABLE = 'goal_completion_policy'

/** Directly after the packaged lazy-dev ruleset (`100`), before plan policy (`500`). */
const SECTION_ORDER = 110

const assetsDirectory = fileURLToPath(new URL('../assets', import.meta.url))
const contractFile = join(assetsDirectory, 'working-principles', 'contract.md')

/** Row configuration; only an explicit false disables the always-on contract. */
interface BundleConfig {
  alwaysOn?: boolean
}

/** One catalog entry and the asset directory that holds its body. */
interface PackagedSkill {
  name: string
  description: string
  directory: string
}

/**
 * Descriptions live here because the catalog needs them before any body loads;
 * a test keeps them identical to each asset's frontmatter.
 */
const SKILLS: readonly PackagedSkill[] = [
  {
    name: 'working-principles',
    description:
      'Load when the always-on working contract needs its rationale: designing, reviewing a plan, judging whether work is finished, or resolving a scope disagreement.',
    directory: 'working-principles',
  },
  {
    name: 'verify-change',
    description:
      'Verify a change before calling it done: reproduce the failure first, reduce one dimension at a time, and judge a run by whether its original trigger fired. Use for bug fixes, regressions, flaky tests, or any claim that a fix works.',
    directory: 'verify-change',
  },
  {
    name: 'instruction-budget',
    description:
      'Audit a workspace instruction file against its documented byte budget and move duplicated or repository-level detail into the docs that own it. Use when AGENTS.md (or an equivalent file) is over budget, feels too long, or a rule keeps being skipped because it is buried in prose.',
    directory: 'instruction-budget',
  },
  {
    name: 'interface-design',
    description:
      'Use when designing, changing, or reviewing any interface: a client UI control, a CLI or installer, an API or function signature, an error message, a README, or a skill or tool definition. Applies the first-time test: a person with no documentation must not have to ask what this is, what the one next action is, what will happen, what happened, or how to recover.',
    directory: 'interface-design',
  },
]

function skillAdapterNote(): string {
  return [
    '',
    '',
    '---',
    '',
    'DeepSeek Harness adapter: this skill ships inside @dsh-studio/plugin-working-principles as first-party guidance adapted for this Harness; it is not pinned upstream text. The full contract is `working-principles/contract.md` in the same package.',
  ].join('\n')
}

export function alwaysOnFooter(): string {
  return [
    '',
    '',
    'Always-on: @dsh-studio/plugin-working-principles. Say "stop working principles" or "normal mode" to suspend; `alwaysOn: false` disables.',
  ].join('\n')
}

/** Build the provider that lists both candidates and reads a body on demand. */
function createSkillProvider(note: string): SkillProvider {
  const invocation = { modelInvocable: true, userInvocable: true }
  const candidates: SkillCandidate[] = SKILLS.map((skill) => {
    const directory = join(assetsDirectory, skill.directory)
    return {
      name: skill.name,
      description: skill.description,
      invocation,
      provider: PROVIDER_NAME,
      source: 'bundled',
      resourceBase: { kind: 'directory', path: directory.replaceAll('\\', '/') },
      rank: BUNDLED_SKILL_RANK,
      locator: join(directory, 'SKILL.md'),
    }
  })
  return {
    name: PROVIDER_NAME,
    list: () => Promise.resolve(candidates),
    async get(loaded, options) {
      const index = SKILLS.findIndex((skill) => skill.name === loaded.name)
      const skill = SKILLS[index]
      const candidate = candidates[index]
      if (skill === undefined || candidate === undefined) return undefined
      const body = await readFile(join(assetsDirectory, skill.directory, 'SKILL.md'), {
        encoding: 'utf8',
        signal: options.signal,
      })
      return {
        name: skill.name,
        description: skill.description,
        invocation,
        provider: PROVIDER_NAME,
        source: 'bundled',
        resourceBase: candidate.resourceBase,
        content: `${body}${note}`,
      }
    },
  }
}

/** The goal-continuity status this plugin reads without depending on its package. */
interface GoalContinuityStatus {
  readonly defaultOnPending?: boolean
  readonly assumptionPolicy?: 'operational' | 'reversible'
}

/** The Goal Controller owns goal execution whenever it is mounted. */
function controllerMounted(ctx: Context): boolean {
  try {
    const get = (ctx as unknown as { get(name: string): unknown }).get.bind(ctx)
    return get('goalController') !== undefined
  } catch {
    return false
  }
}

function sessionIdFromContext(context: unknown): string | undefined {
  if (typeof context !== 'object' || context === null) return undefined
  const candidate = context as {
    agent?: { id?: unknown; session?: { id?: unknown } }
    scope?: unknown
  }
  const sessionId = candidate.agent?.session?.id ?? candidate.agent?.id
  if (typeof sessionId === 'string' && sessionId.length > 0) return sessionId
  if (typeof candidate.scope === 'string' && candidate.scope.length > 0) return candidate.scope
  return undefined
}

function activeManagedGoal(ctx: Context, context: unknown): boolean {
  if (!controllerMounted(ctx)) return false
  const sessionId = sessionIdFromContext(context)
  if (sessionId === undefined) return false
  try {
    const controller = ctx.get('goalController') as
      | { status?: (sessionId: string) => { state?: string } }
      | undefined
    const status = controller?.status?.(sessionId)
    return status?.state !== undefined && status.state !== 'absent' && status.state !== 'COMPLETED'
  } catch {
    return false
  }
}

/**
 * Read the effective policy: the controller owns question continuation when mounted;
 * otherwise the standalone legacy goal-continuity status supplies the policy.
 */
function effectiveDefaultOnPending(ctx: Context, context?: unknown): string {
  if (activeManagedGoal(ctx, context)) {
    return 'controller: authorized reversible defaults proceed; no timeout or assumed answer'
  }
  try {
    const get = (ctx as unknown as { get(name: string): unknown }).get.bind(ctx)
    const status = get('goalContinuityStatus') as GoalContinuityStatus | undefined
    if (status?.defaultOnPending !== true) {
      return 'disabled: timeout: -1; withhold dependent work'
    }
    return status.assumptionPolicy === 'reversible' ? 'enabled/reversible' : 'enabled/operational'
  } catch {
    return 'disabled: timeout: -1; withhold dependent work'
  }
}

/**
 * Read the effective goal creation policy: in controller mode the agent creates every
 * goal and no automatic adoption exists; standalone legacy keeps checkpoint adoption.
 */
function effectiveGoalCreation(ctx: Context): string {
  if (controllerMounted(ctx)) {
    return 'Controller: create goal before first step; pause is a round. No adoption from substantial turn/`continue` checkpoint; omitted stays absent. Single-turn/one-line/informational: none.'
  }
  return 'goal before first step; pause is a round. `continue` checkpoint adopts one on eligible root turn; substantial turn only with tool-call minimum, two written path groups, open todo; worker start alone insufficient. Stopped/done/one-line/single-turn adopt nothing.'
}

/** The pending-question and blocker policy for the mounted stack. */
function effectiveGoalPendingPolicy(ctx: Context, context?: unknown): string {
  if (activeManagedGoal(ctx, context)) {
    return ' `waiting-user` only for proven owner-only: payment/top-up, login/MFA, physical access, owner-held data, or authority beyond a grant. Not blockers: difficulty/uncertainty/context loss/provider limits. Propose action, why owner-only, alternatives checked, dependents/evidence; resolution re-evaluates without resume.'
  }
  return ' No blockers: difficulty, uncertainty, checks, context loss, provider/internal limits, grants. Owner: payment/top-up, login/MFA, physical access, owner-held data, authority beyond a grant; name action, why owner-only, alternatives checked, dependents, evidence.'
}

/** The completion and block-review policy for the mounted stack. */
function effectiveGoalCompletionPolicy(ctx: Context, context?: unknown): string {
  if (activeManagedGoal(ctx, context)) {
    return 'Completion and blockers are proposals until Goal Controller validates current evidence per requirement. Completion: `goal_controller_propose_completion`; blockers: `update_goal blocked` + structured `blocked_reason`. Model terminal updates/checkpoint `done` never commit.'
  }
  return "An independent block review gates a proposed goal block: a denied block continues with the review's next action, an allowed block names exactly one user-only action, and it is never a reason to ask permission. Report `complete` only from current evidence for every requirement."
}

/** Register the working contract as an interpolated system-prompt section. */
function registerContract(ctx: Context): void {
  ctx.systemPrompt.variable(DEFAULT_ON_PENDING_VARIABLE, (context) =>
    effectiveDefaultOnPending(ctx, context),
  )
  ctx.systemPrompt.variable(GOAL_CREATION_VARIABLE, () => effectiveGoalCreation(ctx))
  ctx.systemPrompt.variable(GOAL_PENDING_POLICY_VARIABLE, (context) =>
    effectiveGoalPendingPolicy(ctx, context),
  )
  ctx.systemPrompt.variable(GOAL_COMPLETION_POLICY_VARIABLE, (context) =>
    effectiveGoalCompletionPolicy(ctx, context),
  )
  const contract = readFileSync(contractFile, 'utf8')
  const section: PromptSection = {
    name: SECTION_NAME,
    order: SECTION_ORDER,
    text: `${contract}${alwaysOnFooter()}`,
  }
  ctx.systemPrompt.section(section)
}

/**
 * Register both skills and, unless the row configures `alwaysOn: false`, the
 * always-on contract.
 */
export function apply(ctx: Context, config: BundleConfig = {}): void {
  ctx.skills.registerProvider(() => createSkillProvider(skillAdapterNote()))
  if (config.alwaysOn !== false) registerContract(ctx)
}
