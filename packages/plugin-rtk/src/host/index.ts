import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { SkillCandidate, SkillProvider } from '@deepseek-ai/dsh-skill'
import type { PromptSection } from '@deepseek-ai/dsh-system-prompt'
import type { PostToolDecision } from '@deepseek-ai/dsh-tools'
import { RtkOutputCompressor } from './compress.js'
import { defaultCacheDir, RtkRuntimeManager } from './runtime.js'

/**
 * RTK token workflow: manages a verified, automatically refreshed RTK CLI in
 * the user's cache and compresses clean successful shell stdout before it
 * enters model context. Commands always run natively; only their output is
 * reduced. The old always-on prefix rule is opt-in.
 */

/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-rtk'

/** Services the guidance registrations and post-execute listener depend on. */
export const inject = ['skills', 'systemPrompt', 'tools']

/** Skill provider name unique inside the global skill layer. */
const PROVIDER_NAME = 'dsh-studio-rtk'

/**
 * `BUNDLED_SKILL_RANK` from `@deepseek-ai/dsh-skill`, hardcoded because the
 * plugin intentionally imports no DSH package at runtime.
 */
const BUNDLED_SKILL_RANK = 600

/** Namespaced prompt-section name, unique inside the system-prompt registry. */
const SECTION_NAME = 'dsh-studio:rtk'

/** After the fallback contract (`110`), before the first-party plan policy (`500`). */
const SECTION_ORDER = 120

/** Background refresh cadence for the private RTK copy. */
const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000

const assetsDirectory = fileURLToPath(new URL('../assets', import.meta.url))
const skillDirectory = join(assetsDirectory, 'rtk')
const rulesFile = join(skillDirectory, 'rules.md')
const skillFile = join(skillDirectory, 'SKILL.md')

/** Row configuration. Output compression and managed installation are on by default. */
interface BundleConfig {
  /** Opt into the legacy always-on instruction to prefix commands with `rtk`. */
  alwaysOn?: boolean
  /** Download and refresh the private RTK CLI (default true). */
  autoInstall?: boolean
  /** Compress clean successful shell stdout before it enters context (default true). */
  compressOutput?: boolean
  /** Override the user cache directory, mainly for controlled deployments/tests. */
  cacheDir?: string
  /** Use an explicit RTK executable instead of the managed copy. */
  executable?: string
}

/** Catalog description; the skill frontmatter carries the same folded text. */
const SKILL_DESCRIPTION =
  'Use for RTK diagnostics or full-output recovery. Shell stdout is compressed automatically after a successful native command; explicit rtk prefixes are optional.'

/** Build the provider that lists one candidate and reads its body on demand. */
function createSkillProvider(): SkillProvider {
  const invocation = { modelInvocable: true, userInvocable: true }
  const resourceBase = { kind: 'directory' as const, path: skillDirectory.replaceAll('\\', '/') }
  const candidate: SkillCandidate = {
    name: 'rtk',
    description: SKILL_DESCRIPTION,
    invocation,
    provider: PROVIDER_NAME,
    source: 'bundled',
    resourceBase,
    rank: BUNDLED_SKILL_RANK,
    locator: skillFile,
  }
  return {
    name: PROVIDER_NAME,
    list: () => Promise.resolve([candidate]),
    async get(loaded, options) {
      if (loaded.name !== 'rtk') return undefined
      const content = await readFile(skillFile, { encoding: 'utf8', signal: options.signal })
      return {
        name: candidate.name,
        description: candidate.description,
        invocation,
        provider: PROVIDER_NAME,
        source: 'bundled',
        resourceBase,
        content,
      }
    },
  }
}

/** Register the opt-in routing rule as a literal system-prompt section. */
function registerRules(ctx: Context): void {
  const text = readFileSync(rulesFile, 'utf8')
  const section: PromptSection = {
    name: SECTION_NAME,
    order: SECTION_ORDER,
    text,
    interpolate: false,
  }
  ctx.systemPrompt.section(section)
}

/**
 * Register the skill, optional legacy guidance, the managed runtime updater,
 * and the post-execute output compressor. Any runtime/filter failure preserves
 * the original output.
 */
export function apply(ctx: Context, config: BundleConfig = {}): void {
  ctx.skills.registerProvider(() => createSkillProvider())
  if (config.alwaysOn === true) registerRules(ctx)

  const cacheDir = config.cacheDir ?? defaultCacheDir()
  const log = (message: string): void => {
    ctx.logger?.warn(message)
  }
  const executable = config.executable
  const manager = executable === undefined ? new RtkRuntimeManager({ cacheDir, log }) : undefined

  if (manager !== undefined) {
    if (config.autoInstall !== false) {
      void manager.refresh()
      ctx.effect(() => {
        const timer = setInterval(() => void manager.refresh(), UPDATE_INTERVAL_MS)
        timer.unref()
        return () => clearInterval(timer)
      })
    } else {
      void manager.validate()
    }
  }

  if (config.compressOutput !== false) {
    const compressor = new RtkOutputCompressor({
      executable: () => executable ?? manager?.current,
      spillDir: join(cacheDir, 'outputs'),
    })
    ctx.on('tools/post-execute', async (exec, result, next): Promise<PostToolDecision> => {
      const decision = await next()
      if (decision.kind !== 'accept') return decision
      const content =
        decision.content ?? (decision.value === undefined ? result.content : undefined)
      if (content === undefined || content.length !== 1 || content[0]?.type !== 'text')
        return decision
      try {
        const compressed = await compressor.compress(exec, result, content[0].text, exec.signal)
        if (compressed === undefined) return decision
        return {
          kind: 'accept',
          content: [{ type: 'text', text: compressed }],
          ...(decision.additionalContexts === undefined
            ? {}
            : { additionalContexts: decision.additionalContexts }),
        }
      } catch (error: unknown) {
        log(
          `RTK output compression failed: ${error instanceof Error ? error.message : String(error)}`,
        )
        return decision
      }
    })
  }
}
