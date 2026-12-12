import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { SkillCandidate, SkillProvider } from '@deepseek-ai/dsh-skill'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { buildBoardTool } from './board.js'
import { defaultCommandRunner } from './command.js'
import { readBacklogConfig } from './config.js'
import {
  type CredentialReader,
  fetchGithubApi,
  mintInstallationToken,
  readPrivateKey,
} from './github.js'
import { buildPublishTool } from './publisher.js'
import type { ScheduleApi } from './schedule.js'
import {
  buildAdminTool,
  buildClaimTool,
  buildConfigTool,
  buildLockTool,
  type HostSeams,
} from './tools.js'

/**
 * Backlog-automation plugin: registers the machine-local job registry and the
 * shared Host machinery. Nothing runs at registration: no scan, timer, GitHub
 * call, or scheduled task, so a disabled row costs nothing.
 */

/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-backlog'

/** Services the registrations depend on. */
export const inject = ['credentials', 'skills', 'tools']

/** Skill name advertised in the catalog and loaded on demand. */
const SKILL_NAME = 'backlog'

/** Skill provider name unique inside the global skill layer. */
const PROVIDER_NAME = 'dsh-studio-backlog'

/**
 * `BUNDLED_SKILL_RANK` from `@deepseek-ai/dsh-skill@0.2.2-rc.2`, hardcoded
 * because the plugin intentionally imports no DSH package at runtime.
 */
const BUNDLED_SKILL_RANK = 600

/** Catalog text; a test keeps it identical to the asset's frontmatter. */
const SKILL_DESCRIPTION =
  'Backlog automation: run the configured nightly jobs through one machine-local registry and the GitHub App identity. Use for the backlog bootstrap, sync, preflight, dedicated checkout, claims, checkout lock, owner board, and issue publication; the jobs themselves are separate skills.'

const assetsDirectory = fileURLToPath(new URL('../assets/backlog', import.meta.url))
const skillFile = join(assetsDirectory, 'SKILL.md')

const invocation = { modelInvocable: true, userInvocable: true }

function skillAdapterNote(): string {
  return [
    '',
    '',
    '---',
    '',
    'DeepSeek Harness adapter: this skill ships inside @dsh-studio/plugin-backlog as first-party guidance for this Harness; it is not pinned upstream text. The registry is the machine-local `.dsh/backlog.json` and every public write goes through the bundled Host tools.',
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

/** The session's effective working directory, or the process directory as a fallback. */
function workspaceOf(exec: ToolRunContext): string {
  const agent = exec.agent as unknown as { session?: { header?: { cwd?: string } } } | undefined
  const cwd = agent?.session?.header?.cwd
  return typeof cwd === 'string' && cwd.trim() !== '' ? cwd : process.cwd()
}

/** Register the on-demand skill and the shared Host tools; no scan runs at registration. */
export function apply(ctx: Context): void {
  ctx.skills.registerProvider(() => createSkillProvider(skillAdapterNote()))

  const credentials = ctx.get('credentials') as CredentialReader | undefined
  const api = fetchGithubApi()
  const readConfig = readBacklogConfig
  const seams: HostSeams = {
    resolveRoot: workspaceOf,
    gh: defaultCommandRunner,
    openspec: defaultCommandRunner,
    git: defaultCommandRunner,
    api,
    credentials: credentials ?? { readRecord: () => Promise.resolve(undefined) },
    schedule: () => ctx.get('schedule') as ScheduleApi | undefined,
    tools: { get: (toolName: string) => ctx.tools.get(toolName) },
    readConfig,
    now: () => Date.now(),
  }

  const token = async (root: string, signal?: AbortSignal): Promise<string> => {
    const config = readConfig(root)
    const privateKey = await readPrivateKey(seams.credentials, config.app.privateKeySecret)
    return (
      await mintInstallationToken({
        appId: config.app.appId,
        installationId: config.app.installationId,
        privateKey,
        api,
        ...(signal === undefined ? {} : { signal }),
      })
    ).token
  }

  const tools: ToolDefinition[] = [
    buildConfigTool(seams),
    buildAdminTool(seams),
    buildClaimTool(seams),
    buildLockTool(seams),
    buildBoardTool({
      resolveRoot: workspaceOf,
      gh: defaultCommandRunner,
      token,
      readConfig,
    }),
    buildPublishTool({ resolveRoot: workspaceOf, gh: defaultCommandRunner, token }),
  ]
  for (const tool of tools) ctx.tools.register(tool)
}
