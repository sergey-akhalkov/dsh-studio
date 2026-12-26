import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { SkillCandidate, SkillProvider } from '@deepseek-ai/dsh-skill'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { checkCheckout } from '@dsh-studio/plugin-dependencies'
import { buildBoardTool } from './board.js'
import { defaultCommandRunner, dependencyCommandRunner } from './command.js'
import { readBacklogConfig, trackerBoundaryError } from './config.js'
import { buildDependencyTool } from './dependency.js'
import {
  type CredentialReader,
  fetchGithubApi,
  mintInstallationToken,
  readPrivateKey,
} from './github.js'
import {
  type AutomationReceiptApi,
  buildImplementationTool,
  integrationPassContractError,
  integrationStatusContractError,
  type MergeGateApi,
  mergeAuthorizationContractError,
  mergeBaseUpdateContractError,
  type ReviewStatusApi,
} from './implementation.js'
import { buildIssueTool, type IssueSessionApi } from './issue-delivery.js'
import { buildMonitorTool } from './monitor.js'
import {
  type EvidenceQuery,
  PERFORMANCE_JOB,
  PROJECT_EVIDENCE_SERVICE,
  type ProjectEvidenceApi,
} from './performance-contract.js'
import { buildPerformanceEvidenceTool } from './performance-evidence.js'
import {
  performanceFrozenLabels,
  performanceOperationGuard,
  performancePublishGuard,
} from './performance-publication.js'
import {
  createPerformanceSources,
  readProjectReviewEvidence,
  readVitestMeasurements,
  readWorkflowPhaseEvidence,
} from './performance-sources.js'
import {
  buildPerformanceWindowTool,
  readPerformanceWindowRecords,
  recordPerformanceRejection,
} from './performance-window.js'
import { buildProposalTool } from './proposal.js'
import { buildPublishTool } from './publisher.js'
import type { ReleaseReviewService } from './release-gate.js'
import { buildReleaseTool } from './release-tool.js'
import {
  listAllTasks,
  type ScheduleApi,
  type ScheduledReminder,
  type ScheduleTask,
  scheduledReminderFromEvents,
  scheduledReminderMatches,
} from './schedule.js'
import { readTaskBinding, type TaskBinding, taskBindingFile } from './state.js'
import { TOKENOMICS_JOB } from './tokenomics-contract.js'
import {
  buildTokenomicsEvidenceTool,
  type TokenomicsEvidenceSource,
} from './tokenomics-evidence.js'
import {
  tokenomicsFrozenLabels,
  tokenomicsOperationGuard,
  tokenomicsPublishGuard,
} from './tokenomics-publication.js'
import {
  buildTokenomicsWindowTool,
  readTokenomicsWindowRecords,
  recordTokenomicsRejection,
} from './tokenomics-window.js'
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

/** Skill provider name unique inside the global skill layer. */
const PROVIDER_NAME = 'dsh-studio-backlog'

/**
 * `BUNDLED_SKILL_RANK` from `@deepseek-ai/dsh-skill@0.2.2-rc.2`, hardcoded
 * because the plugin intentionally imports no DSH package at runtime.
 */
const BUNDLED_SKILL_RANK = 600

/** One shipped skill: its asset directory and the catalog text of its frontmatter. */
interface SkillAsset {
  readonly name: string
  readonly description: string
  readonly directory: string
}

/** Catalog text; a test keeps each one identical to its asset's frontmatter. */
const SKILLS: readonly SkillAsset[] = [
  {
    name: 'backlog',
    directory: 'backlog',
    description:
      'Backlog automation: run the configured nightly jobs through one machine-local registry and the GitHub App identity. Use for the backlog bootstrap, sync, preflight, dedicated checkout, claims, checkout lock, owner board, and issue publication; the jobs themselves are separate skills.',
  },
  {
    name: 'backlog-proposal',
    directory: 'backlog-proposal',
    description:
      'Backlog proposal job: turn owner-approved issues into one plan-only OpenSpec change pull request per change. Use for the approved-only selection, the proposal branch and plan date, the strict validation and whole-spec PASS gate, and the app-authored Refs-only pull request the owner approves with a standard GitHub review.',
  },
  {
    name: 'backlog-exploratory',
    directory: 'backlog-exploratory',
    description:
      'Backlog exploratory discovery job: run one bounded, read-only exploration and file at most the configured number of app-authored bug issues with the exploratory testing and priority labels. Use for the read-only focus, the P0-P3 severity, the evidence, the timebox, and the publication through backlog_publish; it writes no code and opens no change.',
  },
  {
    name: 'backlog-refactoring',
    directory: 'backlog-refactoring',
    description:
      'Backlog refactoring discovery job: run one bounded, read-only audit, rank candidate paths with evidence, risk, and the proposed class, and file at most the configured number of app-authored refactoring issues. Use for the read-only register and its publication through backlog_publish; it makes no production edit and opens no change.',
  },
  {
    name: 'backlog-retro',
    directory: 'backlog-retro',
    description:
      'Backlog retrospective job: run the existing session-retro method on the configured cadence from the owner main checkout. Use for the main-checkout evidence root, the preserved .dsh/session-retro publisher progress, the bundled session_retro_publish tool, and the migration from the old weekly task; it creates no change.',
  },
  {
    name: 'backlog-performance-tuning',
    directory: 'backlog-performance-tuning',
    description:
      'Backlog performance-tuning discovery job: run one bounded, read-only investigation of the engineering cycle from project evidence, rank recoverable bottlenecks, and publish at most one app-authored finding per observation window with the performance-optimization label. Use for the evidence collection, openspec-explore handoff, candidate register, owner gate, frozen publication intent, measurement gaps, and private report; it writes no code and opens no change.',
  },
  {
    name: 'backlog-tokenomics',
    directory: 'backlog-tokenomics',
    description:
      'Backlog tokenomics discovery job: run one bounded, read-only investigation of the cost of verified engineering results from project evidence, preserve billing, estimate, and resource modes, rank attainable savings under quality, speed, verification, and autonomy guardrails, and publish at most one app-authored finding per observation window with the tokenomics label. Use for the bounded evidence, openspec-explore handoff, component accounting, tariffs, measurement gaps, frozen publication intent, and private report; it writes no code and opens no change.',
  },
  {
    name: 'backlog-implementation',
    directory: 'backlog-implementation',
    description:
      'Backlog implementation job: select the merged changes whose receipt matches the current whole-spec PASS, compose the uncapped conflict-aware batch, run one tagged worker and one worktree per lane, start the task reviews explicitly, open one app-authored implementation pull request per change, run the owner H1 approval, the shell archive, merge the verified archive-only H2 under that standing approval without a second owner approval, and open or update the batched release pull request. Also supports direct `openspec-apply` entry. Use for the implementation, archive, unarchive, and release boundaries; it writes no review verdict and never force-pushes.',
  },
  {
    name: 'backlog-monitor',
    directory: 'backlog-monitor',
    description:
      'Backlog monitor job: process every open automation pull request and owner issue label events. Use for the presentation head, the owner APPROVED review filter, the host-signing receipt, the proposal merge, the single H1 archive approval flow, the archive and unarchive path, event-identity remark replies, the conflict base merge, the check-attempt wait, and the one escalation per stall or repeated failure.',
  },
  {
    name: 'backlog-dependency-update',
    directory: 'backlog-dependency-update',
    description:
      'Backlog dependency update job: run the daily read-only inventory check, research every selected upstream change against the fetched setup, record source references and retire/retain/no-overlap decisions, apply the Host-owned row procedures and the ordered publication gate, and open one app-authored aggregated pull request the owner approves for the monitor to merge.',
  },
  {
    name: 'backlog-release',
    directory: 'backlog-release',
    description:
      'Backlog daily release job: plan, prepare, publish, and reconcile a release of all published changes on main. Use for the read-only planning, the Host-owned version and notes decisions, the complete local release gate, the guarded GitHub App fast-forward push, CI publication and issue closure recovery, and the two-hour escalation; it never overrides Host decisions, pushes tags, or initiates a release while the release job is disabled.',
  },
]

const skillsRoot = fileURLToPath(new URL('../assets', import.meta.url))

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

/** Build the provider that lists every shipped skill and reads each body on demand. */
function createSkillProvider(note: string): SkillProvider {
  const candidates = SKILLS.map((skill): SkillCandidate => {
    const directory = join(skillsRoot, skill.directory)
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
      const index = candidates.findIndex((candidate) => candidate.name === loaded.name)
      const candidate = candidates[index]
      const skill = SKILLS[index]
      if (candidate === undefined || skill === undefined || typeof candidate.locator !== 'string') {
        return undefined
      }
      const body = await readFile(candidate.locator, { encoding: 'utf8', signal: options.signal })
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

/** The session's effective working directory, or the process directory as a fallback. */
function workspaceOf(exec: ToolRunContext): string {
  const agent = exec.agent as unknown as { session?: { header?: { cwd?: string } } } | undefined
  const cwd = agent?.session?.header?.cwd
  return typeof cwd === 'string' && cwd.trim() !== '' ? cwd : process.cwd()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Validate and bind the workflows review-status service contract. */
export function reviewStatusService(service: unknown): ReviewStatusApi | undefined {
  if (!isRecord(service) || typeof service.summaries !== 'function') return undefined
  const summaries = service.summaries.bind(service) as ReviewStatusApi['summaries']
  const integrationPass =
    typeof service.integrationPass === 'function'
      ? (service.integrationPass.bind(service) as NonNullable<ReviewStatusApi['integrationPass']>)
      : undefined
  const integrationStatus =
    typeof service.integrationStatus === 'function'
      ? (service.integrationStatus.bind(service) as NonNullable<
          ReviewStatusApi['integrationStatus']
        >)
      : undefined
  return {
    summaries,
    ...(integrationPass === undefined
      ? {}
      : {
          integrationPass: async (workspace: string, change: string): Promise<boolean> => {
            const result: unknown = await integrationPass(workspace, change)
            const problem = integrationPassContractError(result)
            if (problem !== undefined) {
              throw new Error(`the workflows integrationPass response is incompatible: ${problem}`)
            }
            return result as boolean
          },
        }),
    ...(integrationStatus === undefined
      ? {}
      : {
          integrationStatus: async (
            workspace: string,
            change: string,
          ): Promise<Awaited<ReturnType<NonNullable<ReviewStatusApi['integrationStatus']>>>> => {
            const result: unknown = await integrationStatus(workspace, change)
            const problem = integrationStatusContractError(result)
            if (problem !== undefined) {
              throw new Error(
                `the workflows integrationStatus response is incompatible: ${problem}`,
              )
            }
            return result as Awaited<ReturnType<NonNullable<ReviewStatusApi['integrationStatus']>>>
          },
        }),
    ...(typeof service.sectionVerdicts === 'function'
      ? {
          sectionVerdicts: service.sectionVerdicts.bind(service) as NonNullable<
            ReviewStatusApi['sectionVerdicts']
          >,
        }
      : {}),
    ...(typeof service.assignmentStatus === 'function'
      ? {
          assignmentStatus: service.assignmentStatus.bind(service) as NonNullable<
            ReviewStatusApi['assignmentStatus']
          >,
        }
      : {}),
  }
}

/** Validate and bind the workflows automation-receipt service contract. */
export function automationReceiptService(service: unknown): AutomationReceiptApi | undefined {
  if (
    !isRecord(service) ||
    typeof service.verify !== 'function' ||
    typeof service.planDigest !== 'function' ||
    typeof service.issue !== 'function'
  ) {
    return undefined
  }
  return {
    verify: service.verify.bind(service) as AutomationReceiptApi['verify'],
    planDigest: service.planDigest.bind(service) as AutomationReceiptApi['planDigest'],
    issue: service.issue.bind(service) as AutomationReceiptApi['issue'],
  }
}

/** Validate and bind the workflows merge-gate service contract. */
export function mergeGateService(service: unknown): MergeGateApi | undefined {
  if (
    !isRecord(service) ||
    typeof service.authorize !== 'function' ||
    typeof service.baseUpdate !== 'function'
  ) {
    return undefined
  }
  const authorize = service.authorize.bind(service) as MergeGateApi['authorize']
  const baseUpdate = service.baseUpdate.bind(service) as MergeGateApi['baseUpdate']
  return {
    authorize: async (input): Promise<Awaited<ReturnType<MergeGateApi['authorize']>>> => {
      const result: unknown = await authorize(input)
      const problem = mergeAuthorizationContractError(result)
      if (problem !== undefined) {
        throw new Error(
          `the workflows merge gate authorization response is incompatible: ${problem}`,
        )
      }
      return result as Awaited<ReturnType<MergeGateApi['authorize']>>
    },
    baseUpdate: async (input): Promise<Awaited<ReturnType<MergeGateApi['baseUpdate']>>> => {
      const result: unknown = await baseUpdate(input)
      const problem = mergeBaseUpdateContractError(result)
      if (problem !== undefined) {
        throw new Error(`the workflows merge gate base-update response is incompatible: ${problem}`)
      }
      return result as Awaited<ReturnType<MergeGateApi['baseUpdate']>>
    },
  }
}

/**
 * The opening (first non-context) user message of the calling session only.
 * A later message never grants scheduled-job access.
 */
function callerPromptOf(exec: ToolRunContext): string {
  const agent = exec.agent as unknown as
    | { session?: { snapshotEvents?: () => readonly unknown[] } }
    | undefined
  try {
    const events = agent?.session?.snapshotEvents?.() ?? []
    for (const event of events) {
      if (!isRecord(event) || event.type !== 'user/message') continue
      const data = event.data
      if (!isRecord(data) || !Array.isArray(data.content)) continue
      const source = isRecord(data.source) ? data.source : undefined
      if (
        source !== undefined &&
        (source.kind === 'runtime-context' ||
          source.kind === 'notification' ||
          source.kind === 'subagent-settlement')
      ) {
        continue
      }
      const texts: string[] = []
      for (const part of data.content) {
        if (isRecord(part) && typeof part.text === 'string') texts.push(part.text)
      }
      return texts.join('\n')
    }
    return ''
  } catch {
    return ''
  }
}

/** The fresh Session's schedule-produced reminder, when its opening message has one. */
function scheduledReminderOf(exec: ToolRunContext): ScheduledReminder | undefined {
  const agent = exec.agent as unknown as
    | { session?: { snapshotEvents?: () => readonly unknown[] } }
    | undefined
  try {
    return scheduledReminderFromEvents(agent?.session?.snapshotEvents?.() ?? [])
  } catch {
    return undefined
  }
}

/**
 * A tokenomics/performance-style scheduled job tool accepts only the prompt
 * delivered by the active schedule task bound to that job in this checkout.
 */
async function scheduledJobPrompt(
  exec: ToolRunContext,
  jobId: string,
  readSchedule: () => ScheduleApi | undefined,
): Promise<string | undefined> {
  const delivery = scheduledReminderOf(exec)
  if (delivery === undefined) return undefined
  const checkoutPath = workspaceOf(exec)
  let binding: TaskBinding | undefined
  try {
    binding = await readTaskBinding(checkoutPath)
  } catch {
    return undefined
  }
  if (binding === undefined) return undefined
  let schedule: ScheduleApi | undefined
  try {
    schedule = readSchedule()
  } catch {
    schedule = undefined
  }
  if (schedule === undefined) return undefined
  let tasks: readonly ScheduleTask[]
  try {
    tasks = await listAllTasks(schedule)
  } catch {
    return undefined
  }
  const mainRoot = binding.mainRoot ?? checkoutPath
  return scheduledReminderMatches({
    delivery,
    jobId,
    checkoutPath,
    mainRoot,
    binding,
    tasks,
  })
    ? delivery.prompt
    : undefined
}

const BACKLOG_TASK_MARKER =
  /\[dsh-studio:backlog-task registry=[0-9a-f]{16} job=([a-z][a-z0-9-]*) checkout=[^\]\s]+\]/u

/** The backlog job to which the calling scheduled session is bound, when its opening prompt names one. */
function callerJobOf(exec: ToolRunContext): string | undefined {
  const match = BACKLOG_TASK_MARKER.exec(callerPromptOf(exec))
  return match?.[1]
}

/** The fresh session's start time for window derivation (not the tool call time). */
function sessionStartOf(exec: ToolRunContext): number {
  const agent = exec.agent as unknown as
    | { session?: { header?: { createdAt?: unknown } } }
    | undefined
  const createdAt = agent?.session?.header?.createdAt
  return typeof createdAt === 'number' && Number.isFinite(createdAt) ? createdAt : Date.now()
}

function callerSessionIdOf(exec: ToolRunContext): string | undefined {
  const agent = exec.agent as unknown as
    | { id?: unknown; session?: { header?: { id?: unknown } } }
    | undefined
  const id = agent?.id ?? agent?.session?.header?.id
  return typeof id === 'string' && id.trim() !== '' ? id.trim() : undefined
}

/** The bound main-project root stored by bootstrap/sync in the checkout binding. */
function mainRootOf(checkoutRoot: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(taskBindingFile(checkoutRoot), 'utf8'))
    if (!isRecord(parsed)) return undefined
    return typeof parsed.mainRoot === 'string' && parsed.mainRoot.trim() !== ''
      ? parsed.mainRoot.trim()
      : undefined
  } catch {
    return undefined
  }
}

/** Register the on-demand skills and the shared Host tools; no scan runs at registration. */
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
    skills: { list: (request) => ctx.skills.list(request) },
    readConfig,
    now: () => Date.now(),
  }

  const token = async (root: string, signal?: AbortSignal): Promise<string> => {
    const config = readConfig(root)
    const trackerError = trackerBoundaryError(config)
    if (trackerError !== undefined) throw new Error(trackerError)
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

  /** The workflows services are optional; the job stops with a remedy when absent. */
  const reviews = (): ReviewStatusApi | undefined => {
    try {
      return reviewStatusService(ctx.get('workflowsReviewStatus'))
    } catch {
      return undefined
    }
  }
  const receipts = (): AutomationReceiptApi | undefined => {
    try {
      return automationReceiptService(ctx.get('workflowsAutomationReceipt'))
    } catch {
      return undefined
    }
  }
  const releaseReviews = (): ReleaseReviewService | undefined => {
    try {
      const service = ctx.get('workflowsReviewStatus') as
        | { readonly live?: (workspace: string) => Promise<readonly unknown[]> }
        | undefined
      if (service === undefined || typeof service.live !== 'function') return undefined
      const live = service.live.bind(service)
      return { live: (workspace) => live(workspace) }
    } catch {
      return undefined
    }
  }
  const mergeGate = (): MergeGateApi | undefined => {
    try {
      return mergeGateService(ctx.get('workflowsMergeGate'))
    } catch {
      return undefined
    }
  }
  const evidenceService = (): ProjectEvidenceApi | undefined => {
    try {
      return ctx.get(PROJECT_EVIDENCE_SERVICE) as ProjectEvidenceApi | undefined
    } catch {
      return undefined
    }
  }
  const projectEvidence: ProjectEvidenceApi = {
    collectProjectEvidence: async (query) => {
      const service = evidenceService()
      if (service === undefined) {
        return {
          ok: false,
          reason: 'observability evidence service is unavailable',
          remedy:
            'Enable the observability row so its read-only evidence service is mounted, then retry',
        }
      }
      return service.collectProjectEvidence(query)
    },
  }
  const expandExclusions = async (query: EvidenceQuery): Promise<EvidenceQuery> => {
    if (query.exclude.length === 0) return query
    try {
      const service = ctx.get('sessionQuery') as
        | { readonly listSessions?: () => Promise<readonly unknown[]> }
        | undefined
      if (service?.listSessions === undefined) return query
      const listed = await service.listSessions()
      const parentOf = new Map<string, string | undefined>()
      for (const record of listed) {
        if (!isRecord(record) || !isRecord(record.header)) continue
        const header = record.header
        if (typeof header.id !== 'string') continue
        parentOf.set(
          header.id,
          typeof header.parentSession === 'string' ? header.parentSession : undefined,
        )
      }
      const excluded = new Set(query.exclude)
      let changed = true
      while (changed) {
        changed = false
        for (const [id, parent] of parentOf) {
          if (parent !== undefined && excluded.has(parent) && !excluded.has(id)) {
            excluded.add(id)
            changed = true
          }
        }
      }
      return { ...query, exclude: [...excluded] }
    } catch {
      throw new Error(
        'the session hierarchy could not be read for research exclusion; retry after restoring the session query',
      )
    }
  }
  const performanceSources = createPerformanceSources({
    projectEvidence,
    workflowPhases: async (query) => readWorkflowPhaseEvidence(await expandExclusions(query)),
    reviewRecords: async (query) => readProjectReviewEvidence(await expandExclusions(query)),
    testMeasurements: async (query) => readVitestMeasurements(await expandExclusions(query)),
  })
  const tokenomicsEvidenceSource = (): TokenomicsEvidenceSource | undefined => {
    const service = evidenceService() as
      | (ProjectEvidenceApi & {
          collectProjectUsageEvidence?: TokenomicsEvidenceSource['collectProjectUsageEvidence']
        })
      | undefined
    const collect = service?.collectProjectUsageEvidence
    if (typeof collect !== 'function') return undefined
    return {
      collectProjectUsageEvidence: (query) => collect.call(service, query),
    }
  }
  const boundMainRoot = (exec: ToolRunContext): string | undefined => mainRootOf(workspaceOf(exec))
  const sessions = (): IssueSessionApi | undefined => {
    try {
      const controller = ctx.get('sessionController') as
        | {
            prompt?: IssueSessionApi['prompt']
            list?: (request?: unknown) => Promise<{
              readonly items: readonly {
                readonly sessionId?: string
                readonly id?: string
                readonly status?: string
                readonly archived?: boolean
              }[]
            }>
            create?: (request: {
              readonly requestId?: string
              readonly cwd?: string
              readonly content?: readonly { readonly type: 'text'; readonly text: string }[]
            }) => Promise<{ readonly sessionId?: string }>
          }
        | undefined
      if (controller?.prompt === undefined) return undefined
      return {
        prompt: controller.prompt.bind(controller),
        ...(controller.list === undefined
          ? {}
          : { list: () => controller.list?.({}) ?? Promise.resolve({ items: [] }) }),
        ...(controller.create === undefined
          ? {}
          : {
              create: async (request, _signal) => {
                const created = await controller.create?.(request)
                if (created === undefined || typeof created.sessionId !== 'string') {
                  throw new Error('the session controller established no readable session id')
                }
                return { sessionId: created.sessionId }
              },
            }),
      }
    } catch {
      return undefined
    }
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
    buildPublishTool({
      resolveRoot: workspaceOf,
      gh: defaultCommandRunner,
      token,
      guard: async (input, exec) => {
        const callerJob = callerJobOf(exec)
        if (callerJob !== undefined && callerJob !== input.jobId) {
          return `backlog publish: this scheduled session is bound to the backlog job "${callerJob}", not "${input.jobId}"; nothing was sent`
        }
        return (await performancePublishGuard(input)) ?? (await tokenomicsPublishGuard(input))
      },
      authorizeOperation: async (input, exec) => {
        const callerJob = callerJobOf(exec)
        if (callerJob !== undefined && callerJob !== input.jobId) {
          return `backlog publish: this scheduled session is bound to the backlog job "${callerJob}", not "${input.jobId}"; nothing was sent`
        }
        return (await performanceOperationGuard(input)) ?? (await tokenomicsOperationGuard(input))
      },
      draftLabels: async (input) =>
        (await performanceFrozenLabels(input)) ?? (await tokenomicsFrozenLabels(input)),
      onRejected: async (rejected) => {
        if (rejected.jobId === TOKENOMICS_JOB) {
          const logicalRunId = rejected.logicalRunId ?? rejected.runId
          const recorded = await recordTokenomicsRejection({
            checkoutPath: rejected.root,
            ...(rejected.occurrence === undefined ? {} : { occurrence: rejected.occurrence }),
            ...(logicalRunId === undefined ? {} : { runId: logicalRunId }),
            reason: `sanitizer rejected the frozen draft: ${rejected.rule}`,
            diagnostics: [`publisher sanitizer rule "${rejected.rule}"`],
          })
          if (!recorded.ok) {
            throw new Error(
              `backlog publish: the sanitizer rejected the draft (${rejected.rule}) and the tokenomics window rejection could not be recorded (${recorded.remedy}); nothing was sent`,
            )
          }
          return
        }
        if (rejected.jobId !== PERFORMANCE_JOB) return
        const logicalRunId = rejected.logicalRunId ?? rejected.runId
        const recorded = await recordPerformanceRejection({
          checkoutPath: rejected.root,
          ...(rejected.occurrence === undefined ? {} : { occurrence: rejected.occurrence }),
          ...(logicalRunId === undefined ? {} : { runId: logicalRunId }),
          reason: `sanitizer rejected the frozen draft: ${rejected.rule}`,
        })
        if (!recorded.ok) {
          throw new Error(
            `backlog publish: the sanitizer rejected the draft (${rejected.rule}) and the performance window rejection could not be recorded (${recorded.remedy}); nothing was sent`,
          )
        }
      },
    }),
    buildIssueTool({
      resolveRoot: workspaceOf,
      gh: defaultCommandRunner,
      token,
      readConfig,
      now: () => Date.now(),
      callerSessionId: callerSessionIdOf,
    }),
    buildPerformanceEvidenceTool({
      resolveRoot: workspaceOf,
      readConfig,
      mainRoot: boundMainRoot,
      callerPrompt: callerPromptOf,
      callerSessionId: callerSessionIdOf,
      readWindows: (checkoutPath) => readPerformanceWindowRecords(checkoutPath),
      sources: performanceSources,
      researchExclusions: async (exec) => {
        const root = workspaceOf(exec)
        const records = await readPerformanceWindowRecords(root)
        return [
          ...new Set(
            records.flatMap((record) => [
              ...(record.researchSessions ?? []),
              ...(record.owner?.sessionId === undefined ? [] : [record.owner.sessionId]),
            ]),
          ),
        ]
      },
      now: () => Date.now(),
      runStart: sessionStartOf,
    }),
    buildPerformanceWindowTool({
      resolveRoot: workspaceOf,
      readConfig,
      mainRoot: boundMainRoot,
      callerPrompt: callerPromptOf,
      now: () => Date.now(),
      runStart: sessionStartOf,
      callerSessionId: callerSessionIdOf,
    }),
    buildTokenomicsEvidenceTool({
      resolveRoot: workspaceOf,
      readConfig,
      mainRoot: boundMainRoot,
      callerPrompt: (exec) => scheduledJobPrompt(exec, TOKENOMICS_JOB, seams.schedule),
      callerSessionId: callerSessionIdOf,
      readWindows: (checkoutPath) => readTokenomicsWindowRecords(checkoutPath),
      evidenceService: tokenomicsEvidenceSource,
      now: () => Date.now(),
      runStart: sessionStartOf,
    }),
    buildTokenomicsWindowTool({
      resolveRoot: workspaceOf,
      readConfig,
      mainRoot: boundMainRoot,
      callerPrompt: (exec) => scheduledJobPrompt(exec, TOKENOMICS_JOB, seams.schedule),
      now: () => Date.now(),
      runStart: sessionStartOf,
      callerSessionId: callerSessionIdOf,
    }),
    buildProposalTool({
      resolveRoot: workspaceOf,
      gh: defaultCommandRunner,
      git: defaultCommandRunner,
      openspec: defaultCommandRunner,
      token,
      sessions,
      schedule: seams.schedule,
      callerSessionId: callerSessionIdOf,
      reviews: () => {
        try {
          return ctx.get('workflowsReviewStatus') as ReviewStatusApi | undefined
        } catch {
          return undefined
        }
      },
      readConfig,
    }),
    buildImplementationTool({
      resolveRoot: workspaceOf,
      gh: defaultCommandRunner,
      git: defaultCommandRunner,
      openspec: defaultCommandRunner,
      token,
      reviews,
      mergeGate,
      receipts,
      sessions,
      schedule: seams.schedule,
      callerSessionId: callerSessionIdOf,
      readConfig,
      now: () => Date.now(),
    }),
    buildMonitorTool({
      resolveRoot: workspaceOf,
      gh: defaultCommandRunner,
      git: defaultCommandRunner,
      token,
      api,
      reviews,
      mergeGate,
      receipts,
      readConfig,
      now: () => Date.now(),
      sessions,
      schedule: () => {
        try {
          return ctx.get('schedule') as ReturnType<HostSeams['schedule']>
        } catch {
          return undefined
        }
      },
    }),
    buildDependencyTool({
      resolveRoot: workspaceOf,
      git: defaultCommandRunner,
      gh: defaultCommandRunner,
      run: dependencyCommandRunner,
      readConfig,
      token,
      check: (input) => checkCheckout(input),
      now: () => Date.now(),
    }),
    buildReleaseTool({
      resolveRoot: workspaceOf,
      gh: defaultCommandRunner,
      git: defaultCommandRunner,
      token,
      readConfig,
      reviews: releaseReviews,
      now: () => Date.now(),
    }),
  ]
  for (const tool of tools) ctx.tools.register(tool)
}
