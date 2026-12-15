import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import {
  ASSESSMENT_INTERVAL_LIMITS,
  type AuthorizationRecord,
  type AuthorizationSourceKind,
  CONTINUOUS_EXECUTION_DEFAULTS,
  type CompletionBoundary,
  type ContinuousExecutionConfig,
  resolveContinuousExecutionConfig,
} from '../../src/host/execution/contracts.ts'
import type { HostAuth } from '../../src/host/host-auth.ts'
import { linkedWorktreeRoot } from '../../src/host/lane-roots.ts'
import {
  checkpointLaneTag,
  PLAN_LANE_ID,
  planLaneTag,
  startTagsOf,
  tagNamesLane,
} from '../../src/host/lanes.ts'
import { REVIEW_DELIVERY_PROBE } from '../../src/host/review-notice.ts'
import { checkedTaskIds } from '../../src/host/tasks.ts'

/** Fixed limits exercised by the Stage 0 probes. */
export const PROBE_LIMITS = Object.freeze({
  defaultMaxActiveSubagents: 8,
  isolatedCapacityProbe: 12,
  repositoryWriteLanes: 8,
  reservedAssessmentAndReview: 2,
  assessmentIntervalSecondsDefault: 900,
  assessmentIntervalSecondsMin: 1,
  assessmentIntervalSecondsMax: 900,
})

/**
 * Committed Stage 0 capability record. Positive observations come from the
 * isolated controlled runtime in this module and the real reservation, auth,
 * tag and review-primitives in the Workflows package; unresolved runtime
 * limitations keep unattended rollout unqualified until a probe against the
 * running host passes.
 */
export const STAGE0_EVIDENCE = Object.freeze({
  testedRecordedHost: 'DSH 0.2.2-rc.5 (REVIEW_DELIVERY_PROBE, drainSafe: false)',
  pinnedRuntimeSeam: '@deepseek-ai/dsh-subagent 0.2.2-rc.2 (devDependency)',
  entryPoints: [
    'tools/pre-execute waterfall and monotonic tools.guard',
    'SubagentRuntime.startActivation / dispose / sendMessage / drainDescendants',
    'subagent/start and subagent/end lifecycle observations',
    'lane-roots reserveLaneRoot / markLaneRootLive / releaseLaneRoot',
    'HostAuth HMAC signatures for assignment bindings',
  ],
  positiveControls: [
    'isolated throwaway DSH_HOME and git workspace with fake changes',
    'direct owner, structured owner action and authenticated clarification provenance',
    'verified sibling cwd, parent/child/run correlation and completion/failure events',
    'successor admission while the lead is busy, waiting or between turns without a lead call',
    'default eight-child capacity accounting, transient rejection cleanup and resident reuse',
    'exclusive linked-worktree reservations, auth signatures, exact tags and named review context',
  ],
  negativeControls: [
    'user-role subagent settlement notices, delegated messages, injected context and model output grant no authority',
    'unconfined pwsh, run_code, subagent, workflow and other write channels withhold the managed route',
    'offline or restarted parents are not restored by a settlement notice; missing context blocks lead return',
    'denied goal continuation, exhausted goal budget, missing context and user stop block lead obligations',
    'forged, stale, unconfirmed, replayed or contradictory assignment bindings are rejected by both resolvers',
    'drain rejects new admissions; stop rejects new admissions and aborts preparation; pending reservations block competitors',
  ],
  unsupportedRoutes: [
    'unattended execution is not qualified: the pinned runtime package cannot be imported in this workspace and the official agent-loop testkit is absent',
    'parent-delivered drain wake behavior is not verified on the running host; the recorded host probe remains drainSafe: false',
    'unconfined opaque shell, run_code and delegated write channels cannot claim pre-write enforcement',
  ],
  deploymentLimits: {
    runtimeChildLimitDefault: 8,
    isolatedRuntimeProbeLimit: 12,
    repositoryWritingLimit: 8,
    reservedAssessmentAndReview: 2,
    assessmentIntervalSeconds: { min: 1, max: 900, default: 900 },
    continuousExecutionDefault: { enabled: false, maxWriteLanes: 8 },
  },
  recovery: [
    'pending lane-root reservations survive submission crashes and are not released by age or timeout',
    'an uncertain activation remains reserved until verified release; restart drops residency and capacity occupancy',
    'cold resume requires persisted continuable state and available capacity; incompatible workers need verified release before replacement',
    'stop persists cancellation, aborts preparation and preserves worktrees and outstanding obligations',
  ],
  rollback: {
    action: 'disable continuousExecution.enabled in Workflows configuration',
    effects: [
      'prevent new managed admissions',
      'retain execution records, pending obligations, approvals and existing worktrees',
      'reconcile active assignments before returning to manual orchestration',
    ],
    prohibited: [
      'clearing Harness homes',
      'deleting or resetting unfinished worktrees',
      'removing review evidence',
    ],
  },
})

export interface ProbeClock {
  now(): number
  advance(milliseconds: number): number
}

export function createProbeClock(start = 1_000_000): ProbeClock {
  let current = start
  return {
    now: () => current,
    advance: (milliseconds) => {
      current += milliseconds
      return current
    },
  }
}

function deferred<T>(): {
  readonly promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
} {
  let resolveValue: (value: T) => void = () => undefined
  let rejectValue: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolveValue = resolvePromise
    rejectValue = rejectPromise
  })
  return { promise, resolve: resolveValue, reject: rejectValue }
}

function abortError(): Error {
  const error = new Error('This operation was aborted')
  error.name = 'AbortError'
  return error
}

function waitAbortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise
  if (signal.aborted) {
    promise.catch(() => undefined)
    return Promise.reject(abortError())
  }
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const onAbort = (): void => rejectPromise(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolvePromise(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        rejectPromise(error)
      },
    )
  })
}

function sha256(value: string, length?: number): string {
  const digest = createHash('sha256').update(value).digest('hex')
  return length === undefined ? digest : digest.slice(0, length)
}

/* ------------------------------------------------------------------ */
/* Enforcement primitives and owner provenance                         */
/* ------------------------------------------------------------------ */

export type EnforcementChannelId =
  | 'read'
  | 'edit'
  | 'write'
  | 'pwsh'
  | 'run_code'
  | 'subagent'
  | 'workflow'
  | 'other'

export interface EnforcementChannel {
  readonly channel: EnforcementChannelId
  readonly mutation: 'none' | 'path' | 'opaque' | 'delegated'
  readonly interception: readonly ('pre-execute' | 'monotonic-guard' | 'scope-restriction')[]
  readonly destinationVerifiable: boolean
  readonly confinementRequired: boolean
  readonly qualifiesWithPreExecuteOnly: boolean
}

/**
 * Capability matrix observed from the pinned DSH seams: the tool pipeline has
 * a `tools/pre-execute` waterfall, monotonic `tools.guard()` checks and scope
 * restrictions that remove a tool before exposure. Direct path tools can check
 * their destination; shell, `run_code` and delegated tools are opaque unless
 * the runtime confines them or the capability is removed.
 */
export const ENFORCEMENT_PRIMITIVES = Object.freeze([
  'tools/pre-execute waterfall returning allow/deny/cancel/ask',
  'monotonic tools.guard evaluated after pre-execute and approval',
  'scoped tool restriction removing global tools before exposure',
  'scoped tool registration with a visibility predicate',
])

export const ENFORCEMENT_CHANNELS: readonly EnforcementChannel[] = Object.freeze([
  {
    channel: 'read',
    mutation: 'none',
    interception: ['pre-execute', 'monotonic-guard', 'scope-restriction'],
    destinationVerifiable: true,
    confinementRequired: false,
    qualifiesWithPreExecuteOnly: true,
  },
  {
    channel: 'edit',
    mutation: 'path',
    interception: ['pre-execute', 'monotonic-guard', 'scope-restriction'],
    destinationVerifiable: true,
    confinementRequired: false,
    qualifiesWithPreExecuteOnly: true,
  },
  {
    channel: 'write',
    mutation: 'path',
    interception: ['pre-execute', 'monotonic-guard', 'scope-restriction'],
    destinationVerifiable: true,
    confinementRequired: false,
    qualifiesWithPreExecuteOnly: true,
  },
  {
    channel: 'pwsh',
    mutation: 'opaque',
    interception: ['pre-execute', 'monotonic-guard', 'scope-restriction'],
    destinationVerifiable: false,
    confinementRequired: true,
    qualifiesWithPreExecuteOnly: false,
  },
  {
    channel: 'run_code',
    mutation: 'opaque',
    interception: ['pre-execute', 'monotonic-guard', 'scope-restriction'],
    destinationVerifiable: false,
    confinementRequired: true,
    qualifiesWithPreExecuteOnly: false,
  },
  {
    channel: 'subagent',
    mutation: 'delegated',
    interception: ['pre-execute', 'monotonic-guard', 'scope-restriction'],
    destinationVerifiable: false,
    confinementRequired: true,
    qualifiesWithPreExecuteOnly: false,
  },
  {
    channel: 'workflow',
    mutation: 'delegated',
    interception: ['pre-execute', 'monotonic-guard', 'scope-restriction'],
    destinationVerifiable: false,
    confinementRequired: true,
    qualifiesWithPreExecuteOnly: false,
  },
  {
    channel: 'other',
    mutation: 'opaque',
    interception: ['pre-execute', 'monotonic-guard', 'scope-restriction'],
    destinationVerifiable: false,
    confinementRequired: true,
    qualifiesWithPreExecuteOnly: false,
  },
])

export type MessageSource =
  | { readonly kind: 'user'; readonly rpcId?: string; readonly principal?: string }
  | {
      readonly kind: 'subagent-settled'
      readonly form: 'notice'
      readonly senderSessionId: string
      readonly summary: string
      readonly stopReason: string
    }
  | {
      readonly kind: 'agent-message'
      readonly form: 'relay'
      readonly senderSessionId: string
    }
  | { readonly kind: 'user-question-reply'; readonly callId?: string }
  | { readonly kind: 'injected-context' }
  | { readonly kind: 'coordinator-message'; readonly senderSessionId?: string }

export interface OwnerProvenanceEvent {
  readonly role: 'owner' | 'user' | 'assistant' | 'system' | 'coordinator' | 'subagent'
  readonly sessionOrigin?: 'root' | 'subagent'
  readonly sessionId: string
  readonly source?: MessageSource | { readonly kind: string }
  readonly structuredAction?: { readonly interface: string; readonly action: string }
  readonly clarification?: { readonly callId: string; readonly authenticated: boolean }
  readonly text?: string
  readonly goalId?: string
  readonly goalEpoch?: string
}

export interface OwnerProvenance {
  readonly authorized: boolean
  readonly sourceKind?: AuthorizationSourceKind
  readonly reason: string
  readonly goalEpoch?: string
}

/**
 * Classify authorization provenance from the direct event only. A user-role
 * message alone is insufficient: settlement notices, delegated messages,
 * injected context, model output and non-owner principals grant nothing.
 */
export function classifyOwnerProvenance(event: OwnerProvenanceEvent): OwnerProvenance {
  const onRoot = (event.sessionOrigin ?? 'root') === 'root'
  if (!onRoot) {
    return { authorized: false, reason: 'subagent session events carry no owner provenance' }
  }
  if (event.structuredAction !== undefined) {
    const { interface: trustedInterface, action } = event.structuredAction
    if (event.role !== 'owner' && event.role !== 'user') {
      return { authorized: false, reason: 'a structured action must come from an owner surface' }
    }
    if (trustedInterface.trim() === '' || action.trim() === '') {
      return { authorized: false, reason: 'the structured action is incomplete' }
    }
    return {
      authorized: true,
      sourceKind: 'structured_owner_action',
      reason: `trusted structured interface "${trustedInterface}" selected "${action}"`,
      ...(event.goalEpoch === undefined ? {} : { goalEpoch: event.goalEpoch }),
    }
  }
  if (event.role === 'assistant') {
    return { authorized: false, reason: 'model output does not establish owner authorization' }
  }
  const source = event.source
  if (source !== undefined) {
    if (source.kind === 'subagent-settled') {
      return {
        authorized: false,
        reason: 'a user-role subagent settlement notice is not a direct owner message',
      }
    }
    if (source.kind === 'agent-message') {
      return { authorized: false, reason: 'a delegated agent message is not owner authorization' }
    }
    if (source.kind === 'injected-context') {
      return { authorized: false, reason: 'injected context is not owner authorization' }
    }
    if (source.kind === 'coordinator-message') {
      return { authorized: false, reason: 'a coordinator message is not owner authorization' }
    }
    if (source.kind === 'user-question-reply') {
      if (event.clarification?.authenticated !== true) {
        return { authorized: false, reason: 'the clarification reply is not authenticated' }
      }
      if (event.clarification.callId.trim() === '') {
        return { authorized: false, reason: 'the clarification reply names no Host call' }
      }
      return {
        authorized: true,
        sourceKind: 'authenticated_clarification',
        reason: 'authenticated reply to a Host-issued clarification',
        ...(event.goalEpoch === undefined ? {} : { goalEpoch: event.goalEpoch }),
      }
    }
    if (source.kind !== 'user') {
      return { authorized: false, reason: `source "${source.kind}" grants no owner authority` }
    }
    if ((source as { readonly principal?: string }).principal !== undefined) {
      return { authorized: false, reason: 'the message was submitted by a non-owner principal' }
    }
  }
  if (event.role !== 'owner' && !(event.role === 'user' && source?.kind === 'user')) {
    return { authorized: false, reason: 'the event is not a direct owner message' }
  }
  if (source === undefined) {
    return { authorized: false, reason: 'a user-role message without a source is insufficient' }
  }
  return {
    authorized: true,
    sourceKind: 'direct_owner_event',
    reason: 'direct owner message on the authenticated root session',
    ...(event.goalEpoch === undefined ? {} : { goalEpoch: event.goalEpoch }),
  }
}

export interface PreWritePolicy {
  readonly registrationPresent: boolean
  readonly confinedChannels: readonly EnforcementChannelId[]
  readonly removedChannels: readonly EnforcementChannelId[]
}

export interface PreWriteDecision {
  readonly channel: EnforcementChannelId
  readonly decision: 'allowed' | 'denied' | 'withheld-route' | 'removed'
  readonly qualified: boolean
  readonly reason: string
}

const channelById = new Map(ENFORCEMENT_CHANNELS.map((entry) => [entry.channel, entry]))

export function preWriteDecision(
  channel: EnforcementChannelId,
  policy: PreWritePolicy,
): PreWriteDecision {
  const descriptor = channelById.get(channel)
  if (descriptor === undefined) {
    return { channel, decision: 'withheld-route', qualified: false, reason: 'unknown tool channel' }
  }
  if (descriptor.mutation === 'none') {
    return { channel, decision: 'allowed', qualified: true, reason: 'read-only discovery' }
  }
  if (policy.removedChannels.includes(channel)) {
    return {
      channel,
      decision: 'removed',
      qualified: true,
      reason: 'capability removed before exposure',
    }
  }
  if (!descriptor.qualifiesWithPreExecuteOnly && !policy.confinedChannels.includes(channel)) {
    return {
      channel,
      decision: 'withheld-route',
      qualified: false,
      reason: `opaque ${channel} writes cannot be confined before exposure; managed route withheld`,
    }
  }
  if (!policy.registrationPresent) {
    return {
      channel,
      decision: 'denied',
      qualified: true,
      reason: 'no accepted scope registration exists before this managed write',
    }
  }
  if (descriptor.destinationVerifiable) {
    return {
      channel,
      decision: 'allowed',
      qualified: true,
      reason: 'accepted registration authorizes the verified destination',
    }
  }
  return {
    channel,
    decision: 'allowed',
    qualified: true,
    reason: `accepted registration authorizes the confined ${channel} boundary`,
  }
}

export function preWriteQualification(policy: PreWritePolicy): {
  readonly qualified: boolean
  readonly withheldChannels: readonly EnforcementChannelId[]
} {
  const withheldChannels = ENFORCEMENT_CHANNELS.filter(
    (entry) => !preWriteDecision(entry.channel, policy).qualified,
  ).map((entry) => entry.channel)
  return { qualified: withheldChannels.length === 0, withheldChannels }
}

/* ------------------------------------------------------------------ */
/* Isolated workspace                                                  */
/* ------------------------------------------------------------------ */

export interface WorktreeInfo {
  readonly root: string
  readonly branch: string
  readonly base: string
}

export interface IsolatedWorkspace {
  readonly root: string
  readonly repo: string
  readonly home: string
  readonly parent: string
  cleanup(): Promise<void>
  git(...args: string[]): string
  gitIn(cwd: string, ...args: string[]): string
  addWorktree(name: string, options?: { readonly branch?: string }): Promise<WorktreeInfo>
  writeFakeChange(change: string, tasks?: string): Promise<string>
}

export function renderFakeTasks(
  lanes: readonly { readonly title: string; readonly tasks: readonly string[] }[] = [
    { title: '1. Implement core behavior `src/core.ts`', tasks: ['1.1 Add the core module'] },
    { title: '2. Cover checks `src/check.ts`', tasks: ['2.1 Exercise the core module'] },
  ],
): string {
  const lines = ['# Tasks', '']
  for (const lane of lanes) {
    lines.push(`## ${lane.title}`, '')
    for (const task of lane.tasks) lines.push(`- [ ] ${task}`)
    lines.push('')
  }
  return `${lines.join('\n')}\n`
}

export async function createIsolatedWorkspace(
  options: {
    readonly changes?: readonly string[]
    readonly prefix?: string
    readonly tasks?: readonly { readonly title: string; readonly tasks: readonly string[] }[]
  } = {},
): Promise<IsolatedWorkspace> {
  const root = await mkdtemp(join(tmpdir(), options.prefix ?? 'continuous-probe-'))
  const parent = join(root, 'Work')
  const repo = join(parent, 'repo')
  const home = join(root, 'dsh-home')
  await mkdir(repo, { recursive: true })
  await mkdir(home, { recursive: true })
  await writeFile(join(repo, '.gitignore'), '.dsh/\n', 'utf8')
  const gitIn = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim()
  const git = (...args: string[]): string => gitIn(repo, ...args)
  git('init')
  git('config', 'user.name', 'continuous-probe')
  git('config', 'user.email', 'continuous-probe@example.test')

  const workspace: IsolatedWorkspace = {
    root,
    repo,
    home,
    parent,
    cleanup: async () => {
      await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    },
    git,
    gitIn,
    async addWorktree(name, worktreeOptions = {}) {
      const branch = worktreeOptions.branch ?? `lane/${name}`
      const rootPath = join(parent, `wt-${name}`)
      const base = git('rev-parse', 'HEAD')
      git('worktree', 'add', rootPath, '-b', branch, base)
      return { root: rootPath, branch, base }
    },
    async writeFakeChange(change, tasks) {
      const directory = join(repo, 'openspec', 'changes', change)
      await mkdir(join(directory, 'specs', change), { recursive: true })
      await writeFile(join(directory, 'proposal.md'), `# Proposal ${change}\n`, 'utf8')
      await writeFile(
        join(directory, 'design.md'),
        `# Design ${change}\n\n## Context\n\nFake change for isolated probes.\n`,
        'utf8',
      )
      await writeFile(join(directory, 'tasks.md'), tasks ?? renderFakeTasks(options.tasks), 'utf8')
      await writeFile(join(directory, 'specs', change, 'spec.md'), `# Spec ${change}\n`, 'utf8')
      return directory
    },
  }

  for (const change of options.changes ?? []) await workspace.writeFakeChange(change)
  git('add', '-A')
  git('commit', '-m', 'init')
  return workspace
}

/* ------------------------------------------------------------------ */
/* Controlled DSH subagent runtime                                     */
/* ------------------------------------------------------------------ */

export type ControlledStopReason = 'completed' | 'aborted' | 'error' | 'refusal' | 'max-tokens'

export interface ControlledTextBlock {
  readonly type: 'text'
  readonly text: string
}

export interface ControlledResult {
  readonly output: readonly ControlledTextBlock[]
  readonly stopReason: ControlledStopReason
  readonly diagnostic?: string
}

export type ControlledAgentStatus = 'idle' | 'busy' | 'waiting' | 'between-turns' | 'offline'

export type ControlledTurnKind =
  | 'initial'
  | 'continuation'
  | 'cold_resume'
  | 'notice'
  | 'obligation'
  | 'owner'

export interface ControlledAgentTurn {
  readonly id: string
  readonly at: number
  readonly kind: ControlledTurnKind
  readonly runId?: string
  readonly messageId?: string
  readonly obligationId?: string
  readonly prompt?: string
  action?: string
}

export interface ControlledChildRow {
  readonly childId: string
  readonly name: string
  readonly label: string
  readonly delivery: 'parent' | 'caller'
  readonly provider: string
}

export interface ControlledMessage {
  readonly id: string
  readonly from: string
  readonly to: string
  readonly text: string
  readonly source: MessageSource
  readonly at: number
}

export interface ControlledAgent {
  readonly id: string
  readonly name: string
  readonly parentSessionId?: string
  readonly rootId: string
  readonly cwd: string
  readonly depth: number
  status: ControlledAgentStatus
  readonly catalog: ControlledChildRow[]
  readonly turns: ControlledAgentTurn[]
  readonly inbox: ControlledMessage[]
  readonly notices: ControlledMessage[]
  readonly provider?: string
  readonly continuable: boolean
  readonly sessionPersisted: boolean
}

export interface ControlledRuntimeEvent {
  readonly type: 'subagent/start' | 'subagent/end'
  readonly at: number
  readonly info: {
    readonly runId: string
    readonly provider: string
    readonly parentSessionId: string
    readonly id: string
    readonly local: boolean
    readonly stopReason?: ControlledStopReason
    readonly lastAssistantMessage?: readonly ControlledTextBlock[]
  }
}

export interface ControlledStartMetadata {
  readonly childId: string
  readonly name: string
  readonly provider: string
  readonly label: string
  readonly description?: string
  readonly cwd: string
  readonly delivery: 'parent' | 'caller'
  readonly at: number
}

export interface ControlledProviderOptions {
  readonly name: string
  readonly continuable?: boolean
  readonly coldResume?: boolean
  readonly inheritsParentContext?: boolean
  readonly capabilities?: Partial<{
    readonly agentOptions: boolean
    readonly agentPreset: boolean
    readonly outputSchema: boolean
    readonly depthLimit: boolean
  }>
  readonly transientStartFailures?: number
  readonly startGate?: () => Promise<void>
}

interface StoredProvider {
  readonly options: ControlledProviderOptions
  transientFailuresRemaining: number
}

export interface ControlledStartSpec {
  readonly provider: string
  readonly parent: ControlledAgent
  readonly prompt: readonly ControlledTextBlock[]
  readonly label?: string
  readonly name?: string
  readonly childId?: string
  readonly cwd?: string
  readonly delivery?: 'parent' | 'caller'
  readonly signal?: AbortSignal
  readonly description?: string
}

export interface ControlledActivation {
  readonly childId: string
  readonly name: string
  readonly runId: string
  readonly messageId: string
  readonly result: Promise<ControlledResult>
  dispose(): Promise<void>
}

export class ControlledRuntimeError extends Error {
  readonly code: string

  constructor(message: string, code: string) {
    super(message)
    this.name = 'ControlledRuntimeError'
    this.code = code
  }
}

interface PersistedChildRecord {
  readonly childId: string
  readonly name: string
  readonly parentSessionId: string
  readonly rootId: string
  readonly cwd: string
  readonly depth: number
  readonly provider: string
  readonly continuable: boolean
  readonly coldResumable: boolean
  readonly label: string
  readonly delivery: 'parent' | 'caller'
  readonly local: boolean
  readonly sessionPersisted: boolean
}

export interface ControlledRuntimeSnapshot {
  readonly maxActiveSubagents: number
  readonly providers: readonly ControlledProviderOptions[]
  readonly roots: readonly {
    readonly id: string
    readonly name: string
    readonly cwd: string
    readonly catalog: readonly ControlledChildRow[]
  }[]
  readonly children: readonly PersistedChildRecord[]
}

interface ActiveActivation {
  readonly childId: string
  readonly runId: string
  readonly provider: string
  readonly parentId: string
  readonly rootId: string
  readonly delivery: 'parent' | 'caller'
  readonly continuable: boolean
  readonly coldEpoch: boolean
  readonly messageId: string
  readonly agent: ControlledAgent
  readonly result: ReturnType<typeof deferred<ControlledResult>>
  closed: boolean
  lastResult?: ControlledResult
}

const NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/u
export const LEGAL_AGENT_NAME = NAME_PATTERN

export class ControlledRuntime {
  readonly maxActiveSubagents: number
  readonly clock: ProbeClock
  readonly events: ControlledRuntimeEvent[] = []
  readonly agents = new Map<string, ControlledAgent>()
  readonly occupancyByRoot = new Map<string, number>()
  readonly peakOccupancyByRoot = new Map<string, number>()
  readonly starts: ControlledStartMetadata[] = []
  readonly claimedMessageIds: string[] = []
  readonly history = new Map<string, PersistedChildRecord>()
  private readonly providers = new Map<string, StoredProvider>()
  private readonly active = new Map<string, ActiveActivation>()
  private readonly pendingNames = new Map<string, Set<string>>()
  private readonly closingRoots = new Set<string>()
  private readonly pendingStarts = new Set<AbortController>()
  private readonly persistedRoots = new Map<
    string,
    {
      readonly id: string
      readonly name: string
      readonly cwd: string
      readonly catalog: readonly ControlledChildRow[]
    }
  >()
  private sequence = 0
  private messageSequence = 0
  private draining = false

  constructor(options: { readonly maxActiveSubagents?: number; readonly clock?: ProbeClock } = {}) {
    this.maxActiveSubagents = options.maxActiveSubagents ?? PROBE_LIMITS.defaultMaxActiveSubagents
    this.clock = options.clock ?? createProbeClock()
  }

  registerProvider(options: ControlledProviderOptions): void {
    this.providers.set(options.name, {
      options: { ...options },
      transientFailuresRemaining: options.transientStartFailures ?? 0,
    })
  }

  providerNames(): readonly string[] {
    return [...this.providers.keys()]
  }

  getProvider(name: string): ControlledProviderOptions | undefined {
    return this.providers.get(name)?.options
  }

  createRoot(options: {
    readonly id: string
    readonly cwd: string
    readonly status?: ControlledAgentStatus
    readonly name?: string
  }): ControlledAgent {
    const agent: ControlledAgent = {
      id: options.id,
      name: options.name ?? 'lead',
      rootId: options.id,
      cwd: options.cwd,
      depth: 0,
      status: options.status ?? 'idle',
      catalog: [],
      turns: [],
      inbox: [],
      notices: [],
      continuable: true,
      sessionPersisted: true,
    }
    this.agents.set(agent.id, agent)
    this.persistedRoots.set(agent.id, {
      id: agent.id,
      name: agent.name,
      cwd: agent.cwd,
      catalog: agent.catalog,
    })
    return agent
  }

  occupancy(root: ControlledAgent | string): number {
    const rootId = typeof root === 'string' ? root : root.rootId
    return this.occupancyByRoot.get(rootId) ?? 0
  }

  isResident(childId: string): boolean {
    const activation = this.active.get(childId)
    return activation !== undefined && !activation.closed
  }

  activationFor(childId: string): ControlledActivation | undefined {
    const activation = this.active.get(childId)
    if (activation === undefined || activation.closed) return undefined
    return {
      childId: activation.childId,
      name: activation.agent.name,
      runId: activation.runId,
      messageId: activation.messageId,
      result: activation.result.promise,
      dispose: async () => {
        await this.disposeActivation(activation.childId, activation.runId)
      },
    }
  }

  private assertProvider(name: string): StoredProvider {
    const provider = this.providers.get(name)
    if (provider === undefined) {
      throw new ControlledRuntimeError(
        `no subagent provider registered for "${name}"`,
        'NO_PROVIDER',
      )
    }
    return provider
  }

  private assertAdmittingRoot(rootId: string): void {
    if (this.draining) {
      throw new ControlledRuntimeError(
        'subagents are draining; the operation was not admitted',
        'DRAINING',
      )
    }
    if (this.closingRoots.has(rootId)) {
      throw new ControlledRuntimeError(
        `subagent tree "${rootId}" is draining; the operation was not admitted`,
        'DRAINING',
      )
    }
  }

  private reserveSlot(rootId: string): () => void {
    const current = this.occupancyByRoot.get(rootId) ?? 0
    if (current >= this.maxActiveSubagents) {
      throw new ControlledRuntimeError(
        `subagent limit reached (active child limit: ${String(this.maxActiveSubagents)}); wait for an existing child to finish or complete this work with the current agents`,
        'ACTIVATION_LIMIT_REACHED',
      )
    }
    const next = current + 1
    this.occupancyByRoot.set(rootId, next)
    this.peakOccupancyByRoot.set(rootId, Math.max(this.peakOccupancyByRoot.get(rootId) ?? 0, next))
    let released = false
    return () => {
      if (released) return
      released = true
      const remaining = Math.max(0, (this.occupancyByRoot.get(rootId) ?? 1) - 1)
      this.occupancyByRoot.set(rootId, remaining)
    }
  }

  private reserveName(
    parent: ControlledAgent,
    requested: string | undefined,
  ): { readonly name: string; releasePending(): void } {
    const pending = this.pendingNames.get(parent.id) ?? new Set<string>()
    const taken = (candidate: string): boolean =>
      pending.has(candidate) || parent.catalog.some((row) => row.name === candidate)
    let name: string
    if (requested === undefined) {
      let ordinal = 1
      while (taken(`agent-${String(ordinal)}`)) ordinal += 1
      name = `agent-${String(ordinal)}`
    } else {
      if (!NAME_PATTERN.test(requested) || requested === 'lead') {
        throw new ControlledRuntimeError(
          `agent name ${JSON.stringify(requested)} is invalid; use 1-32 lower-case letters, digits, or hyphens starting with a letter, other than "lead"`,
          'INVALID_AGENT_NAME',
        )
      }
      if (taken(requested)) {
        throw new ControlledRuntimeError(
          `agent name ${JSON.stringify(requested)} is already used by another subagent you created; choose another name`,
          'DUPLICATE_AGENT_NAME',
        )
      }
      name = requested
    }
    pending.add(name)
    this.pendingNames.set(parent.id, pending)
    const releasePending = (): void => {
      pending.delete(name)
      if (pending.size === 0 && this.pendingNames.get(parent.id) === pending) {
        this.pendingNames.delete(parent.id)
      }
    }
    return { name, releasePending }
  }

  private waitGate(gate: (() => Promise<void>) | undefined, signal: AbortSignal): Promise<void> {
    return gate === undefined ? Promise.resolve() : waitAbortable(gate(), signal)
  }

  async startActivation(spec: ControlledStartSpec): Promise<ControlledActivation> {
    if (this.draining) {
      throw new ControlledRuntimeError(
        'subagents are draining; the operation was not admitted',
        'DRAINING',
      )
    }
    if (spec.signal?.aborted === true) throw abortError()
    const provider = this.assertProvider(spec.provider)
    const parent = spec.parent
    if (this.agents.get(parent.id) !== parent || parent.status === 'offline') {
      throw new ControlledRuntimeError(
        'subagent creation requires the exact live parent agent',
        'UNAUTHORIZED',
      )
    }
    this.assertAdmittingRoot(parent.rootId)
    const delivery = spec.delivery ?? 'parent'
    const local = provider.options.continuable !== false
    if (!local && delivery === 'caller' && spec.name !== undefined) {
      throw new ControlledRuntimeError(
        'agent names require a cataloged child; caller-delivered external runs are not cataloged',
        'UNSUPPORTED_CAPABILITY',
      )
    }
    const cwd =
      spec.cwd === undefined
        ? parent.cwd
        : isAbsolute(spec.cwd)
          ? spec.cwd
          : resolve(parent.cwd, spec.cwd)
    const releaseSlot = this.reserveSlot(parent.rootId)
    let reservation: { readonly name: string; releasePending(): void }
    try {
      reservation = this.reserveName(parent, spec.name)
    } catch (error) {
      releaseSlot()
      throw error
    }
    const internal = new AbortController()
    this.pendingStarts.add(internal)
    const signal =
      spec.signal === undefined ? internal.signal : AbortSignal.any([spec.signal, internal.signal])
    let published = false
    try {
      await this.waitGate(provider.options.startGate, signal)
      if (signal.aborted) throw abortError()
      if (this.closingRoots.has(parent.rootId)) {
        throw new ControlledRuntimeError(
          `subagent tree "${parent.rootId}" is draining; the operation was not admitted`,
          'DRAINING',
        )
      }
      if (provider.transientFailuresRemaining > 0) {
        provider.transientFailuresRemaining -= 1
        throw new ControlledRuntimeError(
          `subagent limit reached (active child limit: ${String(this.maxActiveSubagents)}); transient provider rejection`,
          'ACTIVATION_LIMIT_REACHED',
        )
      }
      this.sequence += 1
      const childId = spec.childId ?? `child-${String(this.sequence)}`
      if (this.active.has(childId) || this.agents.has(childId) || this.history.has(childId)) {
        throw new ControlledRuntimeError(`subagent "${childId}" already exists`, 'DUPLICATE_CHILD')
      }
      const runId = `run-${String(this.sequence)}`
      const childName = parent.depth === 0 ? reservation.name : `${parent.name}/${reservation.name}`
      const child: ControlledAgent = {
        id: childId,
        name: childName,
        parentSessionId: parent.id,
        rootId: parent.rootId,
        cwd,
        depth: parent.depth + 1,
        status: 'busy',
        catalog: [],
        turns: [],
        inbox: [],
        notices: [],
        provider: spec.provider,
        continuable: local,
        sessionPersisted: true,
      }
      this.agents.set(childId, child)
      const label = spec.label ?? `agent ${spec.provider}`
      if (local || delivery === 'parent') {
        parent.catalog.push({
          childId,
          name: reservation.name,
          label,
          delivery,
          provider: spec.provider,
        })
      }
      const record: PersistedChildRecord = {
        childId,
        name: childName,
        parentSessionId: parent.id,
        rootId: parent.rootId,
        cwd,
        depth: child.depth,
        provider: spec.provider,
        continuable: local,
        coldResumable: local && provider.options.coldResume !== false,
        label,
        delivery,
        local,
        sessionPersisted: true,
      }
      this.history.set(childId, record)
      this.messageSequence += 1
      const messageId = `msg-${String(this.messageSequence)}`
      const result = deferred<ControlledResult>()
      const activation: ActiveActivation = {
        childId,
        runId,
        provider: spec.provider,
        parentId: parent.id,
        rootId: parent.rootId,
        delivery,
        continuable: local,
        coldEpoch: false,
        messageId,
        agent: child,
        result,
        closed: false,
      }
      this.active.set(childId, activation)
      published = true
      this.starts.push({
        childId,
        name: childName,
        provider: spec.provider,
        label,
        ...(spec.description === undefined ? {} : { description: spec.description }),
        cwd,
        delivery,
        at: this.clock.now(),
      })
      this.sequence += 1
      child.turns.push({
        id: `turn-${String(this.sequence)}`,
        at: this.clock.now(),
        kind: 'initial',
        runId,
        messageId,
        prompt: spec.prompt.map((block) => block.text).join('\n'),
      })
      this.events.push({
        type: 'subagent/start',
        at: this.clock.now(),
        info: {
          runId,
          provider: spec.provider,
          parentSessionId: parent.id,
          id: childId,
          local,
        },
      })
      const onAbort = (): void => {
        void this.disposeActivation(childId, runId)
      }
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
      return {
        childId,
        name: child.name,
        runId,
        messageId,
        result: result.promise,
        dispose: async () => {
          await this.disposeActivation(childId, runId)
        },
      }
    } catch (error) {
      if (!published) releaseSlot()
      throw error
    } finally {
      this.pendingStarts.delete(internal)
      reservation.releasePending()
    }
  }

  private notifySettlement(activation: ActiveActivation, result: ControlledResult): void {
    if (activation.delivery !== 'parent') return
    const parent = this.agents.get(activation.parentId)
    if (parent === undefined || parent.status === 'offline') return
    const textPart = result.output
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('\n')
    const summary =
      result.stopReason === 'completed'
        ? `Background subagent ${activation.agent.name} finished and will do no further work unless you send it more.`
        : `Background subagent ${activation.agent.name} was stopped or failed (${result.stopReason}).`
    this.messageSequence += 1
    const message: ControlledMessage = {
      id: `msg-${String(this.messageSequence)}`,
      from: activation.childId,
      to: parent.id,
      text: textPart === '' ? summary : `${summary}\n${textPart}`,
      source: {
        kind: 'subagent-settled',
        form: 'notice',
        senderSessionId: activation.childId,
        summary,
        stopReason: result.stopReason,
      },
      at: this.clock.now(),
    }
    parent.notices.push(message)
    parent.inbox.push(message)
    if (parent.status === 'idle' || parent.status === 'between-turns') {
      parent.status = 'busy'
      this.sequence += 1
      parent.turns.push({
        id: `turn-${String(this.sequence)}`,
        at: this.clock.now(),
        kind: 'notice',
        messageId: message.id,
        prompt: message.text,
      })
    }
  }

  private closeActivation(activation: ActiveActivation, result: ControlledResult): void {
    if (activation.closed) return
    activation.closed = true
    this.active.delete(activation.childId)
    activation.agent.status = 'offline'
    const release = this.occupancyByRoot.get(activation.rootId) ?? 0
    this.occupancyByRoot.set(activation.rootId, Math.max(0, release - 1))
    const history = this.history.get(activation.childId)
    if (history !== undefined) {
      this.history.set(activation.childId, { ...history, sessionPersisted: true })
    }
    this.events.push({
      type: 'subagent/end',
      at: this.clock.now(),
      info: {
        runId: activation.runId,
        provider: activation.provider,
        parentSessionId: activation.parentId,
        id: activation.childId,
        local: activation.continuable,
        stopReason: result.stopReason,
        ...(result.output.length === 0 ? {} : { lastAssistantMessage: result.output }),
      },
    })
    this.notifySettlement(activation, result)
    activation.result.resolve(result)
  }

  settleChild(
    childId: string,
    outcome: {
      readonly stopReason: ControlledStopReason
      readonly text?: string
      readonly diagnostic?: string
      readonly keepResident?: boolean
    },
  ): ControlledResult {
    const activation = this.active.get(childId)
    if (activation === undefined || activation.closed) {
      throw new ControlledRuntimeError(`subagent "${childId}" is not active`, 'NOT_RESUMABLE')
    }
    const result: ControlledResult = {
      output: outcome.text === undefined ? [] : [{ type: 'text', text: outcome.text }],
      stopReason: outcome.stopReason,
      ...(outcome.diagnostic === undefined ? {} : { diagnostic: outcome.diagnostic }),
    }
    if (outcome.keepResident === true) {
      activation.lastResult = result
      activation.agent.status = 'idle'
      return result
    }
    this.closeActivation(activation, result)
    return result
  }

  async disposeActivation(childId: string, runId?: string): Promise<void> {
    const activation = this.active.get(childId)
    if (activation === undefined || activation.closed) return
    if (runId !== undefined && activation.runId !== runId) return
    this.closeActivation(activation, { output: [], stopReason: 'aborted' })
  }

  async sendMessage(
    sender: ControlledAgent,
    targetId: string,
    content: readonly ControlledTextBlock[],
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<string> {
    if (options.signal?.aborted === true) throw abortError()
    if (this.agents.get(sender.id) !== sender || sender.status === 'offline') {
      throw new ControlledRuntimeError(
        'subagent tree access requires the exact live caller',
        'UNAUTHORIZED',
      )
    }
    if (sender.id === targetId) {
      throw new ControlledRuntimeError(
        'send_message requires another agent in the subagent tree',
        'UNAUTHORIZED',
      )
    }
    this.assertAdmittingRoot(sender.rootId)
    const text = content.map((block) => block.text).join('\n')
    this.messageSequence += 1
    const messageId = `msg-${String(this.messageSequence)}`
    const message = (to: string): ControlledMessage => ({
      id: messageId,
      from: sender.id,
      to,
      text,
      source: { kind: 'agent-message', form: 'relay', senderSessionId: sender.id } as MessageSource,
      at: this.clock.now(),
    })
    const resident = this.active.get(targetId)
    if (resident !== undefined && !resident.closed) {
      if (resident.rootId !== sender.rootId) {
        throw new ControlledRuntimeError('target belongs to another subagent tree', 'UNAUTHORIZED')
      }
      if (!resident.continuable) {
        throw new ControlledRuntimeError(
          `subagent "${targetId}" does not accept follow-up input`,
          'NOT_CONTINUABLE',
        )
      }
      resident.agent.inbox.push(message(targetId))
      return messageId
    }
    const history = this.history.get(targetId)
    if (history === undefined) {
      throw new ControlledRuntimeError(`subagent "${targetId}" is unavailable`, 'NOT_RESUMABLE')
    }
    if (history.rootId !== sender.rootId) {
      throw new ControlledRuntimeError(
        'subagent is absent from its creator catalog',
        'UNAUTHORIZED',
      )
    }
    if (!history.continuable || !history.coldResumable) {
      throw new ControlledRuntimeError(
        `subagent "${targetId}" has no supported continuation state and cannot be resumed; choose a different target`,
        'NOT_RESUMABLE',
      )
    }
    this.assertAdmittingRoot(sender.rootId)
    const releaseSlot = this.reserveSlot(sender.rootId)
    try {
      this.sequence += 1
      const runId = `run-${String(this.sequence)}`
      let child = this.agents.get(targetId)
      if (child === undefined) {
        child = {
          id: history.childId,
          name: history.name,
          parentSessionId: history.parentSessionId,
          rootId: history.rootId,
          cwd: history.cwd,
          depth: history.depth,
          status: 'busy',
          catalog: [],
          turns: [],
          inbox: [],
          notices: [],
          provider: history.provider,
          continuable: history.continuable,
          sessionPersisted: true,
        }
        this.agents.set(targetId, child)
      } else {
        child.status = 'busy'
      }
      const activation: ActiveActivation = {
        childId: targetId,
        runId,
        provider: history.provider,
        parentId: history.parentSessionId,
        rootId: history.rootId,
        delivery: history.delivery,
        continuable: history.continuable,
        coldEpoch: true,
        messageId,
        agent: child,
        result: deferred<ControlledResult>(),
        closed: false,
      }
      this.active.set(targetId, activation)
      child.inbox.push(message(targetId))
      this.events.push({
        type: 'subagent/start',
        at: this.clock.now(),
        info: {
          runId,
          provider: history.provider,
          parentSessionId: history.parentSessionId,
          id: targetId,
          local: history.local,
        },
      })
      return messageId
    } catch (error) {
      releaseSlot()
      throw error
    }
  }

  claimMessage(childId: string): ControlledAgentTurn | undefined {
    const activation = this.active.get(childId)
    if (activation === undefined || activation.closed) return undefined
    const message = activation.agent.inbox.shift()
    if (message === undefined) return undefined
    this.claimedMessageIds.push(message.id)
    this.sequence += 1
    const turn: ControlledAgentTurn = {
      id: `turn-${String(this.sequence)}`,
      at: this.clock.now(),
      kind: activation.coldEpoch ? 'cold_resume' : 'continuation',
      runId: activation.runId,
      messageId: message.id,
      prompt: message.text,
    }
    activation.agent.turns.push(turn)
    activation.agent.status = 'busy'
    return turn
  }

  async drainDescendants(parents: readonly ControlledAgent[]): Promise<void> {
    const roots = new Set(
      parents
        .filter((parent) => this.agents.get(parent.id) === parent && parent.rootId === parent.id)
        .map((parent) => parent.id),
    )
    for (const rootId of roots) this.closingRoots.add(rootId)
    for (const controller of [...this.pendingStarts]) controller.abort()
    for (const activation of [...this.active.values()]) {
      if (!roots.has(activation.rootId)) continue
      this.closeActivation(activation, { output: [], stopReason: 'aborted' })
    }
  }

  restartSnapshot(): ControlledRuntimeSnapshot {
    const providers: ControlledProviderOptions[] = [...this.providers.values()].map((stored) => {
      const { startGate: _startGate, ...options } = stored.options
      return { ...options, transientStartFailures: 0 }
    })
    const roots: Array<{
      readonly id: string
      readonly name: string
      readonly cwd: string
      readonly catalog: readonly ControlledChildRow[]
    }> = []
    for (const agent of this.agents.values()) {
      if (agent.depth !== 0) continue
      roots.push({ id: agent.id, name: agent.name, cwd: agent.cwd, catalog: [...agent.catalog] })
    }
    for (const root of this.persistedRoots.values()) {
      if (!roots.some((entry) => entry.id === root.id)) roots.push(root)
    }
    return {
      maxActiveSubagents: this.maxActiveSubagents,
      providers,
      roots,
      children: [...this.history.values()].map((entry) => ({ ...entry })),
    }
  }

  static fromSnapshot(
    snapshot: ControlledRuntimeSnapshot,
    options: { readonly clock?: ProbeClock } = {},
  ): ControlledRuntime {
    const runtime = new ControlledRuntime({
      maxActiveSubagents: snapshot.maxActiveSubagents,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
    })
    for (const provider of snapshot.providers) runtime.registerProvider(provider)
    for (const root of snapshot.roots) runtime.persistedRoots.set(root.id, root)
    for (const child of snapshot.children) runtime.history.set(child.childId, child)
    return runtime
  }

  restoreRoot(
    rootId: string,
    options: { readonly status?: ControlledAgentStatus } = {},
  ): ControlledAgent | undefined {
    const snapshot = this.persistedRoots.get(rootId)
    if (snapshot === undefined) return undefined
    const existing = this.agents.get(rootId)
    if (existing !== undefined && existing.status !== 'offline') return existing
    const agent: ControlledAgent = {
      id: snapshot.id,
      name: snapshot.name,
      rootId: snapshot.id,
      cwd: snapshot.cwd,
      depth: 0,
      status: options.status ?? 'idle',
      catalog: [...snapshot.catalog],
      turns: [],
      inbox: [],
      notices: [],
      continuable: true,
      sessionPersisted: true,
    }
    this.agents.set(agent.id, agent)
    return agent
  }
}

/* ------------------------------------------------------------------ */
/* Runtime, configuration and enforcement evidence                     */
/* ------------------------------------------------------------------ */

export interface EnforcementEvidence {
  readonly primitives: readonly string[]
  readonly channels: readonly EnforcementChannel[]
  readonly qualification: ReturnType<typeof preWriteQualification>
}

export interface HostRuntimeEvidence {
  readonly host: {
    readonly recordedProbe: typeof REVIEW_DELIVERY_PROBE
    readonly installDirPresent: boolean
    readonly profile: string | undefined
  }
  readonly runtime: {
    readonly versions: Readonly<Record<string, string | undefined>>
    readonly importable: boolean
    readonly missingPackage: string | undefined
    readonly testkit: string | undefined
  }
  readonly configuration: {
    readonly defaults: typeof CONTINUOUS_EXECUTION_DEFAULTS
    readonly intervalLimits: typeof ASSESSMENT_INTERVAL_LIMITS
    readonly resolvedOmitted: ContinuousExecutionConfig | undefined
  }
  readonly enforcement: EnforcementEvidence
  readonly qualification: {
    readonly unattendedExecution: boolean
    readonly reasons: readonly string[]
  }
}

function installedVersion(specifier: string): string | undefined {
  try {
    const require = createRequire(import.meta.url)
    const path = require.resolve(`${specifier}/package.json`)
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown }
    return typeof manifest.version === 'string' ? manifest.version : undefined
  } catch {
    return undefined
  }
}

function resolvedTestkit(): string | undefined {
  const require = createRequire(import.meta.url)
  for (const specifier of [
    '@deepseek-ai/dsh-agent-loop-testkit',
    '@deepseek-ai/dsh-subagent/testkit',
  ]) {
    try {
      require.resolve(specifier)
      return specifier
    } catch {
      // Try the next known testkit entry.
    }
  }
  return undefined
}

export async function collectHostRuntimeEvidence(): Promise<HostRuntimeEvidence> {
  const versions: Record<string, string | undefined> = {}
  for (const packageName of [
    '@deepseek-ai/dsh-subagent',
    '@deepseek-ai/dsh-agent',
    '@deepseek-ai/dsh-tools',
    '@deepseek-ai/cordis',
  ]) {
    versions[packageName] = installedVersion(packageName)
  }
  let importable = false
  let missingPackage: string | undefined
  try {
    await import('@deepseek-ai/dsh-subagent')
    importable = true
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    missingPackage = /Cannot find package '([^']+)'/u.exec(message)?.[1] ?? 'runtime import failed'
  }
  const resolved = resolveContinuousExecutionConfig(undefined)
  const policy: PreWritePolicy = {
    registrationPresent: true,
    confinedChannels: [],
    removedChannels: [],
  }
  const qualification = preWriteQualification(policy)
  const reasons: string[] = []
  if (!importable) {
    reasons.push(
      `the pinned runtime package cannot be imported in this workspace${missingPackage === undefined ? '' : ` (missing ${missingPackage})`}`,
    )
  }
  if (resolvedTestkit() === undefined) {
    reasons.push('the official agent-loop testkit is not resolvable from the workflows package')
  }
  if (!qualification.qualified) {
    reasons.push(`unconfined write channels remain: ${qualification.withheldChannels.join(', ')}`)
  }
  return {
    host: {
      recordedProbe: REVIEW_DELIVERY_PROBE,
      installDirPresent:
        typeof process.env.DSH_INSTALL_DIR === 'string' && process.env.DSH_INSTALL_DIR !== '',
      profile: process.env.DSH_PROFILE,
    },
    runtime: {
      versions,
      importable,
      missingPackage,
      testkit: resolvedTestkit(),
    },
    configuration: {
      defaults: CONTINUOUS_EXECUTION_DEFAULTS,
      intervalLimits: ASSESSMENT_INTERVAL_LIMITS,
      resolvedOmitted: resolved.ok ? resolved.config : undefined,
    },
    enforcement: {
      primitives: ENFORCEMENT_PRIMITIVES,
      channels: ENFORCEMENT_CHANNELS,
      qualification,
    },
    qualification: {
      unattendedExecution: importable && resolvedTestkit() !== undefined && qualification.qualified,
      reasons,
    },
  }
}

/* ------------------------------------------------------------------ */
/* Controlled Host: provenance, lead return, handoff and reviews       */
/* ------------------------------------------------------------------ */

export type IntakeKind = 'structured_change' | 'plain_prompt' | 'goal'

export interface ControlledAuthorization extends AuthorizationRecord {
  readonly intakeKind: IntakeKind
  readonly modelRegistrationCalls: number
  readonly recordedBeforeManagedWrite: boolean
}

export type LeadAgentStatus = ControlledAgentStatus

export interface ControlledGoal {
  readonly id: string
  readonly epoch: string
  readonly change?: string
  readonly maxRounds: number
  readonly ownerAuthorized: boolean
  roundsUsed: number
  status: 'active' | 'complete' | 'stopped' | 'decision_pending'
}

export type ObligationKind = 'tick' | 'review' | 'correction' | 'decision' | 'integration'

export interface LeadObligation {
  readonly id: string
  readonly kind: ObligationKind
  readonly action: string
  readonly executionRevision: number
  readonly requiredInput: string
  state: 'pending' | 'delivered' | 'blocked' | 'completed'
  reason?: string
}

export interface LeadDeliveryResult {
  readonly delivered: boolean
  readonly state: LeadObligation['state']
  readonly reason?: string
  readonly turnId?: string
}

export interface ReviewFinding {
  readonly id: string
  readonly severity: 'P0' | 'P1' | 'P2'
  readonly summary: string
}

export interface ReviewVerdict {
  readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR'
  readonly findings: readonly ReviewFinding[]
}

export interface HandoffReport {
  readonly workerId: string
  readonly change: string
  readonly worktreeRoot: string
  readonly branch: string
  readonly baseRevision: string
  readonly implementationRevision: string
  readonly completedTasks: readonly string[]
  readonly changedPaths: readonly string[]
  readonly checks: readonly string[]
  readonly remaining?: readonly string[]
  readonly risks?: readonly string[]
}

export interface HandoffLease {
  readonly id: string
  readonly change: string
  readonly root: string
  readonly canonicalRoot: string
  readonly workerId: string
  readonly ownerSessionId: string
  readonly deliveredTasks: readonly string[]
  readonly baseRevision: string
  readonly implementationRevision: string
  readonly transferredAt: number
  active: boolean
}

export interface LeadTickRecord {
  readonly change: string
  readonly taskNumber: string
  readonly root: string
  readonly revision: string
  readonly at: number
  readonly turnId: string
}

export interface ControlledReviewRun {
  readonly definitionId: string
  readonly unitId: string
  readonly change: string
  readonly cwd: string
  readonly childId: string
  readonly provider: string
  readonly verdict: ReviewVerdict['verdict']
  readonly findings: readonly ReviewFinding[]
  readonly startedAt: number
  readonly finishedAt: number
  readonly checkedTaskIds: readonly string[]
  readonly reviewedRevision: string
}

export interface ReviewRequest {
  readonly definitionId: string
  readonly unitId: string
  readonly change: string
  readonly expectedTaskIds?: readonly string[]
  readonly claimedCwd?: string
}

export interface ToolAttemptRecord {
  readonly channel: EnforcementChannelId
  readonly decision: PreWriteDecision['decision']
  readonly qualified: boolean
  readonly reason: string
  readonly at: number
}

function foldPath(value: string): string {
  const unified = resolve(value).replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

export class ControlledExecutionHost {
  readonly clock: ProbeClock
  runtime: ControlledRuntime
  lead: ControlledAgent
  readonly workspace: IsolatedWorkspace
  goal?: ControlledGoal
  stopped?: { readonly at: number; readonly generation: number }
  intake?: ControlledAuthorization
  readonly ownerMessages: Array<{
    readonly at: number
    readonly text: string
    readonly source: MessageSource | { readonly kind: string }
  }> = []
  readonly obligations: LeadObligation[] = []
  readonly pendingObligations: LeadObligation[] = []
  currentObligation?: LeadObligation
  contextAvailable = true
  denyGoalResume = false
  confinedChannels: EnforcementChannelId[] = []
  removedChannels: EnforcementChannelId[] = []
  readonly toolAttempts: ToolAttemptRecord[] = []
  readonly handoffs: HandoffLease[] = []
  readonly ticks: LeadTickRecord[] = []
  readonly reviews: ControlledReviewRun[] = []
  private readonly reviewScripts = new Map<string, ReviewVerdict[]>()
  private readonly reviewDefinitions = new Map<string, { readonly allowed: boolean }>()
  private readonly pendingControllers = new Set<AbortController>()
  private readonly managedWorkers = new Set<string>()
  private sequence = 0
  private leadTurnSequence = 0

  constructor(options: {
    readonly workspace: IsolatedWorkspace
    readonly clock: ProbeClock
    readonly runtime: ControlledRuntime
    readonly lead: ControlledAgent
  }) {
    this.workspace = options.workspace
    this.clock = options.clock
    this.runtime = options.runtime
    this.lead = options.lead
    this.reviewDefinitions.set('task-review', { allowed: true })
  }

  createGoal(options: {
    readonly id: string
    readonly epoch?: string
    readonly change?: string
    readonly maxRounds: number
    readonly ownerAuthorized: boolean
    readonly status?: ControlledGoal['status']
  }): ControlledGoal {
    const goal: ControlledGoal = {
      id: options.id,
      epoch: options.epoch ?? `${options.id}-e1`,
      ...(options.change === undefined ? {} : { change: options.change }),
      maxRounds: options.maxRounds,
      ownerAuthorized: options.ownerAuthorized,
      roundsUsed: 0,
      status: options.status ?? 'active',
    }
    this.goal = goal
    return goal
  }

  allowReviewDefinition(definitionId: string, allowed = true): void {
    this.reviewDefinitions.set(definitionId, { allowed })
  }

  registerIntake(
    event: OwnerProvenanceEvent,
    request: {
      readonly kind: IntakeKind
      readonly change: string
      readonly text: string
      readonly goal?: boolean
    },
  ):
    | { readonly ok: true; readonly authorization: ControlledAuthorization }
    | {
        readonly ok: false
        readonly reason: string
      } {
    const provenance = classifyOwnerProvenance(event)
    if (!provenance.authorized || provenance.sourceKind === undefined) {
      return { ok: false, reason: provenance.reason }
    }
    if (request.goal === true) {
      if (this.goal === undefined) return { ok: false, reason: 'no goal exists to bind provenance' }
      if (!this.goal.ownerAuthorized || this.goal.status === 'stopped') {
        return { ok: false, reason: 'the goal was not established by the owner' }
      }
      if (event.goalId !== undefined && event.goalId !== this.goal.id) {
        return { ok: false, reason: 'the event names a different goal' }
      }
    }
    if (request.kind === 'structured_change' && event.structuredAction === undefined) {
      return { ok: false, reason: 'structured intake requires a structured owner action' }
    }
    this.sequence += 1
    const goalEpoch =
      request.kind === 'goal' && this.goal !== undefined ? this.goal.epoch : provenance.goalEpoch
    const authorization: ControlledAuthorization = {
      authorizationId: `auth-${String(this.sequence)}`,
      sourceKind: provenance.sourceKind,
      sourceEventId: `event-${String(this.sequence)}`,
      rootSessionId: this.lead.id,
      originTurn: 1,
      repositoryId: sha256(this.workspace.repo, 16),
      workspaceId: this.lead.id,
      ...(goalEpoch === undefined ? {} : { goalEpoch }),
      scopeRevision: 1,
      scopeKind: 'changes',
      outcomeDigest: sha256(`${request.change}:implement`),
      outcomes: [{ id: `outcome:${request.change}`, description: `Implement ${request.change}` }],
      units: [request.change],
      allowedPaths: { [request.change]: ['src'] },
      completion: 'implement' satisfies CompletionBoundary,
      parallel: true,
      generation: 1,
      intakeKind: request.kind,
      modelRegistrationCalls: 0,
      recordedBeforeManagedWrite: true,
    }
    this.intake = authorization
    if (event.source !== undefined && event.role === 'owner') {
      this.ownerMessages.push({ at: this.clock.now(), text: request.text, source: event.source })
    } else if (event.role === 'owner' || event.role === 'user') {
      this.ownerMessages.push({
        at: this.clock.now(),
        text: request.text,
        source: { kind: 'structured' },
      })
    }
    return { ok: true, authorization }
  }

  observeOwnerRequest(
    event: OwnerProvenanceEvent,
    request: {
      readonly kind: IntakeKind
      readonly change: string
      readonly text: string
      readonly goal?: boolean
    },
  ): ControlledAuthorization | { readonly ok: false; readonly reason: string } {
    const result = this.registerIntake(event, request)
    return result.ok ? result.authorization : result
  }

  private startLeadTurn(obligation: LeadObligation): LeadDeliveryResult {
    this.leadTurnSequence += 1
    const turnId = `lead-turn-${String(this.leadTurnSequence)}`
    this.lead.status = 'busy'
    this.lead.turns.push({
      id: turnId,
      at: this.clock.now(),
      kind: 'obligation',
      obligationId: obligation.id,
      prompt: obligation.action,
      action: undefined,
    })
    obligation.state = 'delivered'
    obligation.reason = undefined
    this.currentObligation = obligation
    if (this.goal !== undefined && this.goal.status === 'active') this.goal.roundsUsed += 1
    return { delivered: true, state: 'delivered', turnId }
  }

  private attemptDeliver(obligation: LeadObligation): LeadDeliveryResult {
    if (this.stopped !== undefined) {
      obligation.state = 'blocked'
      obligation.reason = 'USER_STOP'
      return { delivered: false, state: 'blocked', reason: 'USER_STOP' }
    }
    if (this.lead.status === 'offline') {
      if (this.contextAvailable) {
        const restored = this.runtime.restoreRoot(this.lead.id, { status: 'idle' })
        if (restored !== undefined) {
          this.lead = restored
        } else {
          obligation.state = 'blocked'
          obligation.reason = 'OFFLINE_PARENT'
          return { delivered: false, state: 'blocked', reason: 'OFFLINE_PARENT' }
        }
      } else {
        obligation.state = 'blocked'
        obligation.reason = 'MISSING_CONTEXT'
        return { delivered: false, state: 'blocked', reason: 'MISSING_CONTEXT' }
      }
    }
    if (this.goal !== undefined) {
      if (this.goal.status === 'stopped') {
        obligation.state = 'blocked'
        obligation.reason = 'USER_STOP'
        return { delivered: false, state: 'blocked', reason: 'USER_STOP' }
      }
      if (this.goal.status === 'decision_pending') {
        obligation.state = 'blocked'
        obligation.reason = 'OWNER_DECISION_REQUIRED'
        return { delivered: false, state: 'blocked', reason: 'OWNER_DECISION_REQUIRED' }
      }
      if (!this.contextAvailable) {
        obligation.state = 'blocked'
        obligation.reason = 'MISSING_CONTEXT'
        return { delivered: false, state: 'blocked', reason: 'MISSING_CONTEXT' }
      }
      if (this.goal.ownerAuthorized !== true) {
        obligation.state = 'blocked'
        obligation.reason = 'OWNER_DECISION_REQUIRED'
        return { delivered: false, state: 'blocked', reason: 'OWNER_DECISION_REQUIRED' }
      }
      if (this.intake?.goalEpoch !== undefined && this.intake.goalEpoch !== this.goal.epoch) {
        obligation.state = 'blocked'
        obligation.reason = 'GOAL_EPOCH_STALE'
        return { delivered: false, state: 'blocked', reason: 'GOAL_EPOCH_STALE' }
      }
      if (this.goal.roundsUsed >= this.goal.maxRounds) {
        obligation.state = 'blocked'
        obligation.reason = 'GOAL_BUDGET_EXHAUSTED'
        return { delivered: false, state: 'blocked', reason: 'GOAL_BUDGET_EXHAUSTED' }
      }
      if (this.denyGoalResume) {
        obligation.state = 'blocked'
        obligation.reason = 'GOAL_CONTINUATION_DENIED'
        return { delivered: false, state: 'blocked', reason: 'GOAL_CONTINUATION_DENIED' }
      }
    }
    if (this.lead.status === 'busy' || this.lead.status === 'waiting') {
      if (!this.pendingObligations.includes(obligation)) this.pendingObligations.push(obligation)
      return { delivered: false, state: 'pending' }
    }
    return this.startLeadTurn(obligation)
  }

  deliverObligation(input: {
    readonly kind: ObligationKind
    readonly action: string
    readonly executionRevision?: number
    readonly requiredInput?: string
  }): LeadDeliveryResult {
    this.sequence += 1
    const obligation: LeadObligation = {
      id: `obligation-${String(this.sequence)}`,
      kind: input.kind,
      action: input.action,
      executionRevision: input.executionRevision ?? 1,
      requiredInput: input.requiredInput ?? 'current',
      state: 'pending',
    }
    this.obligations.push(obligation)
    return this.attemptDeliver(obligation)
  }

  endLeadTurn(options: { readonly status?: 'idle' | 'between-turns' } = {}): void {
    if (this.currentObligation !== undefined) {
      this.currentObligation.state = 'completed'
      this.currentObligation = undefined
    }
    this.lead.status = options.status ?? 'idle'
    if (this.stopped !== undefined) return
    for (const pending of [...this.pendingObligations]) {
      const result = this.attemptDeliver(pending)
      if (result.delivered) {
        const index = this.pendingObligations.indexOf(pending)
        if (index >= 0) this.pendingObligations.splice(index, 1)
        return
      }
      if (result.state === 'blocked') {
        const index = this.pendingObligations.indexOf(pending)
        if (index >= 0) this.pendingObligations.splice(index, 1)
      }
    }
  }

  recordLeadAction(action: string): void {
    const turn = this.lead.turns.at(-1)
    if (turn !== undefined && turn.kind === 'obligation' && turn.action === undefined) {
      turn.action = action
    }
  }

  restartHost(options: { readonly contextAvailable: boolean }): void {
    for (const controller of [...this.pendingControllers]) controller.abort()
    this.pendingControllers.clear()
    this.managedWorkers.clear()
    const snapshot = this.runtime.restartSnapshot()
    this.contextAvailable = options.contextAvailable
    this.runtime = ControlledRuntime.fromSnapshot(snapshot, { clock: this.clock })
    if (options.contextAvailable) {
      const restored = this.runtime.restoreRoot(this.lead.id, { status: 'idle' })
      if (restored !== undefined) {
        restored.turns.push(...this.lead.turns)
        this.lead = restored
      } else {
        this.lead.status = 'offline'
      }
    } else {
      this.lead.status = 'offline'
    }
    this.currentObligation = undefined
  }

  stop(): {
    readonly state: 'stopped'
    readonly admissionEnabled: false
    readonly cancellationRequested: true
    readonly preservedWorktrees: readonly string[]
  } {
    if (this.stopped === undefined) {
      const generation = (this.stopped?.generation ?? 0) + 1
      this.stopped = { at: this.clock.now(), generation }
      for (const controller of [...this.pendingControllers]) controller.abort()
      this.pendingControllers.clear()
      for (const obligation of this.pendingObligations) {
        obligation.state = 'blocked'
        obligation.reason = 'USER_STOP'
      }
      this.pendingObligations.length = 0
      if (this.currentObligation !== undefined) {
        this.currentObligation.state = 'blocked'
        this.currentObligation.reason = 'USER_STOP'
        this.currentObligation = undefined
      }
      for (const childId of [...this.managedWorkers]) {
        void this.runtime.disposeActivation(childId)
      }
      this.managedWorkers.clear()
      if (this.lead.status !== 'offline') this.lead.status = 'idle'
    }
    return {
      state: 'stopped',
      admissionEnabled: false,
      cancellationRequested: true,
      preservedWorktrees: this.handoffs.filter((lease) => lease.active).map((lease) => lease.root),
    }
  }

  async startManagedWorker(
    spec: Omit<ControlledStartSpec, 'signal' | 'parent'> & {
      readonly signal?: AbortSignal
      readonly parent?: ControlledAgent
    },
  ): Promise<ControlledActivation> {
    if (this.stopped !== undefined) {
      throw new ControlledRuntimeError(
        'execution is stopped; admission is disabled',
        'EXECUTION_STOPPED',
      )
    }
    const controller = new AbortController()
    this.pendingControllers.add(controller)
    const signal =
      spec.signal === undefined
        ? controller.signal
        : AbortSignal.any([spec.signal, controller.signal])
    try {
      const activation = await this.runtime.startActivation({
        ...spec,
        parent: spec.parent ?? this.lead,
        signal,
      })
      this.managedWorkers.add(activation.childId)
      return activation
    } finally {
      this.pendingControllers.delete(controller)
    }
  }

  attemptTool(
    channel: EnforcementChannelId,
    policy: Partial<PreWritePolicy> = {},
  ): PreWriteDecision {
    const decision = preWriteDecision(channel, {
      registrationPresent: policy.registrationPresent ?? this.intake !== undefined,
      confinedChannels: policy.confinedChannels ?? this.confinedChannels,
      removedChannels: policy.removedChannels ?? this.removedChannels,
    })
    this.toolAttempts.push({
      channel,
      decision: decision.decision,
      qualified: decision.qualified,
      reason: decision.reason,
      at: this.clock.now(),
    })
    return decision
  }

  async handoff(
    report: HandoffReport,
  ): Promise<
    | { readonly ok: true; readonly lease: HandoffLease }
    | { readonly ok: false; readonly reason: string }
  > {
    if (this.runtime.isResident(report.workerId)) {
      return { ok: false, reason: 'WORKER_STILL_LIVE' }
    }
    const linked = await linkedWorktreeRoot(this.workspace.repo, report.worktreeRoot)
    if ('reason' in linked) return { ok: false, reason: linked.reason }
    const canonicalRoot = linked.root
    if (
      this.handoffs.some(
        (lease) => lease.active && foldPath(lease.root) === foldPath(canonicalRoot),
      )
    ) {
      return { ok: false, reason: 'ROOT_LEASED' }
    }
    const root = await realpath(report.worktreeRoot)
    const head = this.workspace.gitIn(root, 'rev-parse', 'HEAD')
    if (head !== report.implementationRevision) {
      return { ok: false, reason: 'REVISION_MISMATCH' }
    }
    this.sequence += 1
    const lease: HandoffLease = {
      id: `lease-${String(this.sequence)}`,
      change: report.change,
      root,
      canonicalRoot,
      workerId: report.workerId,
      ownerSessionId: this.lead.id,
      deliveredTasks: [...report.completedTasks],
      baseRevision: report.baseRevision,
      implementationRevision: report.implementationRevision,
      transferredAt: this.clock.now(),
      active: true,
    }
    this.handoffs.push(lease)
    return { ok: true, lease }
  }

  releaseLease(leaseId: string): boolean {
    const lease = this.handoffs.find((entry) => entry.id === leaseId)
    if (lease === undefined || !lease.active) return false
    lease.active = false
    return true
  }

  activeLease(change: string): HandoffLease | undefined {
    return this.handoffs.find((lease) => lease.change === change && lease.active)
  }

  async leadTick(
    change: string,
    taskNumber: string,
  ): Promise<
    | { readonly ok: true; readonly tick: LeadTickRecord }
    | { readonly ok: false; readonly reason: string }
  > {
    const obligation = this.currentObligation
    const turn = this.lead.turns.at(-1)
    if (
      this.stopped !== undefined ||
      obligation === undefined ||
      obligation.kind !== 'tick' ||
      turn === undefined ||
      turn.kind !== 'obligation' ||
      this.lead.status !== 'busy'
    ) {
      return { ok: false, reason: 'NOT_AUTHORIZED_LEAD_TURN' }
    }
    const lease = this.activeLease(change)
    if (lease === undefined || lease.ownerSessionId !== this.lead.id) {
      return { ok: false, reason: 'NO_EXCLUSIVE_LEASE' }
    }
    const tasksPath = join(lease.root, 'openspec', 'changes', change, 'tasks.md')
    const markdown = await readFile(tasksPath, 'utf8')
    const pattern = new RegExp(
      `^(\\s*-\\s*\\[) (\\] ${taskNumber.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')} .*)$`,
      'mu',
    )
    if (!pattern.test(markdown)) return { ok: false, reason: 'TASK_NOT_FOUND_OR_ALREADY_CHECKED' }
    const updated = markdown.replace(pattern, '$1x$2')
    await writeFile(tasksPath, updated, 'utf8')
    this.workspace.gitIn(lease.root, 'add', 'openspec')
    this.workspace.gitIn(lease.root, 'commit', '-m', `docs(${change}): tick task ${taskNumber}`)
    const revision = this.workspace.gitIn(lease.root, 'rev-parse', 'HEAD')
    const record: LeadTickRecord = {
      change,
      taskNumber,
      root: lease.root,
      revision,
      at: this.clock.now(),
      turnId: turn.id,
    }
    this.ticks.push(record)
    this.recordLeadAction(`tick ${change} ${taskNumber}`)
    return { ok: true, tick: record }
  }

  scriptReview(unitId: string, verdicts: readonly ReviewVerdict[]): void {
    this.reviewScripts.set(
      unitId,
      verdicts.map((entry) => ({ ...entry })),
    )
  }

  async requestNamedReview(
    request: ReviewRequest,
  ): Promise<
    | { readonly ok: true; readonly run: ControlledReviewRun }
    | { readonly ok: false; readonly reason: string }
  > {
    if (this.stopped !== undefined) return { ok: false, reason: 'USER_STOP' }
    const definition = this.reviewDefinitions.get(request.definitionId)
    if (definition === undefined || !definition.allowed) {
      return { ok: false, reason: 'DEFINITION_NOT_PERMITTED' }
    }
    const lease = this.activeLease(request.change)
    if (lease === undefined || lease.ownerSessionId !== this.lead.id) {
      return { ok: false, reason: 'NO_HANDOFF' }
    }
    if (request.claimedCwd !== undefined && foldPath(request.claimedCwd) !== foldPath(lease.root)) {
      return { ok: false, reason: 'REVIEW_CONTEXT_MISMATCH' }
    }
    const tasksPath = join(lease.root, 'openspec', 'changes', request.change, 'tasks.md')
    const markdown = await readFile(tasksPath, 'utf8')
    const taskIds = checkedTaskIds(markdown)
    if (taskIds.length === 0) return { ok: false, reason: 'NO_CHECKED_TASKS' }
    if (
      request.expectedTaskIds !== undefined &&
      !request.expectedTaskIds.every((id) => taskIds.includes(id))
    ) {
      return { ok: false, reason: 'CHECKED_TASK_MISMATCH' }
    }
    if (this.runtime.getProvider('review') === undefined) {
      return { ok: false, reason: 'REVIEW_PROVIDER_UNAVAILABLE' }
    }
    const reviewedRevision = this.workspace.gitIn(lease.root, 'rev-parse', 'HEAD')
    const scripts = this.reviewScripts.get(request.unitId) ?? []
    const verdict = scripts.shift() ?? ({ verdict: 'PASS', findings: [] } satisfies ReviewVerdict)
    const startedAt = this.clock.now()
    const activation = await this.runtime.startActivation({
      provider: 'review',
      parent: this.lead,
      prompt: [
        {
          type: 'text',
          text: `Review ${request.unitId} for ${request.change} at ${reviewedRevision}`,
        },
      ],
      label: `delegation:${request.definitionId}`,
      description: `delegation:${request.definitionId} ${request.unitId}`,
      cwd: lease.root,
      delivery: 'caller',
    })
    this.runtime.settleChild(activation.childId, {
      stopReason: 'completed',
      text: JSON.stringify(verdict),
    })
    await activation.result
    const finishedAt = this.clock.now()
    const run: ControlledReviewRun = {
      definitionId: request.definitionId,
      unitId: request.unitId,
      change: request.change,
      cwd: lease.root,
      childId: activation.childId,
      provider: 'review',
      verdict: verdict.verdict,
      findings: verdict.findings,
      startedAt,
      finishedAt,
      checkedTaskIds: taskIds,
      reviewedRevision,
    }
    this.reviews.push(run)
    return { ok: true, run }
  }

  async recordFix(input: {
    readonly change: string
    readonly workerId: string
    readonly changedPaths: readonly string[]
    readonly checks: readonly string[]
  }): Promise<
    | { readonly ok: true; readonly implementationRevision: string }
    | { readonly ok: false; readonly reason: string }
  > {
    const lease = this.activeLease(input.change)
    if (lease === undefined) return { ok: false, reason: 'NO_HANDOFF' }
    const lastReview = [...this.reviews]
      .reverse()
      .find((entry) => entry.change === input.change && entry.unitId !== undefined)
    if (lastReview?.verdict !== 'FINDINGS') {
      return { ok: false, reason: 'NO_SETTLED_FINDINGS' }
    }
    if (input.changedPaths.length === 0) return { ok: false, reason: 'NO_CHANGED_CONTENT' }
    if (input.checks.length === 0) return { ok: false, reason: 'NO_PASSING_CHECKS' }
    const target = input.changedPaths[0] as string
    if (target.startsWith('/') || target.includes('..')) {
      return { ok: false, reason: 'UNAUTHORIZED_PATH' }
    }
    const file = join(lease.root, ...target.split('/'))
    await mkdir(join(lease.root, ...target.split('/').slice(0, -1)), { recursive: true })
    let previous = ''
    try {
      previous = await readFile(file, 'utf8')
    } catch {
      // A new file is a valid corrected output.
    }
    await writeFile(file, `${previous}// fix for ${input.workerId}\n`, 'utf8')
    this.workspace.gitIn(lease.root, 'add', target)
    this.workspace.gitIn(
      lease.root,
      'commit',
      '-m',
      `fix(${input.change}): address review findings`,
    )
    const implementationRevision = this.workspace.gitIn(lease.root, 'rev-parse', 'HEAD')
    return { ok: true, implementationRevision }
  }
}

export interface ProbeHarness {
  readonly workspace: IsolatedWorkspace
  readonly clock: ProbeClock
  readonly host: ControlledExecutionHost
  cleanup(): Promise<void>
}

export async function createProbeHarness(
  options: {
    readonly changes?: readonly string[]
    readonly maxActiveSubagents?: number
    readonly leadStatus?: ControlledAgentStatus
  } = {},
): Promise<ProbeHarness> {
  const workspace = await createIsolatedWorkspace({ changes: options.changes ?? ['alpha'] })
  const clock = createProbeClock()
  const runtime = new ControlledRuntime({
    ...(options.maxActiveSubagents === undefined
      ? {}
      : { maxActiveSubagents: options.maxActiveSubagents }),
    clock,
  })
  runtime.registerProvider({ name: 'spawn', continuable: true })
  runtime.registerProvider({ name: 'review', continuable: false, coldResume: false })
  const lead = runtime.createRoot({
    id: 'session-lead',
    cwd: workspace.repo,
    status: options.leadStatus ?? 'idle',
  })
  const host = new ControlledExecutionHost({ workspace, clock, runtime, lead })
  return {
    workspace,
    clock,
    host,
    cleanup: async () => {
      host.stop()
      await workspace.cleanup()
    },
  }
}

/* ------------------------------------------------------------------ */
/* Assignment binding resolver oracle                                  */
/* ------------------------------------------------------------------ */

export const ASSIGNMENT_BINDING_DOMAIN = 'execution/assignment/v1'

export function probeCheckpointIdFor(sessionId: string, turn: number): string {
  const digest = createHash('sha256').update(`${sessionId}:${turn}`).digest('hex').slice(0, 8)
  return `checkpoint-${String(turn)}-${digest}`
}

export interface StandaloneAssignmentBinding {
  readonly executionId: string
  readonly scopeRevision: number
  readonly rootSessionId: string
  readonly originTurn: number
  readonly checkpointId: string
  readonly laneId: string
  readonly owner: string
  readonly scope: readonly string[]
  readonly mode: 'read' | 'write'
  readonly fingerprint: string
  readonly assignmentId: string
  readonly root: string
  readonly generation: number
  readonly childId: string
  readonly runId: string
  readonly tag: string
  readonly parentPlanKey?: string
  readonly partitionRevision?: number
}

export interface SignedStandaloneBinding {
  readonly binding: StandaloneAssignmentBinding
  readonly signature: string
}

export function signStandaloneBinding(
  binding: StandaloneAssignmentBinding,
  auth: HostAuth,
): SignedStandaloneBinding {
  return { binding, signature: auth.sign(ASSIGNMENT_BINDING_DOMAIN, binding) }
}

export interface AssignmentExpectedAuthority {
  readonly rootSessionId: string
  readonly generation: number
  readonly scopeRevision: number
  readonly owner: string
  readonly scope: readonly string[]
  readonly mode: 'read' | 'write'
  readonly root: string
  readonly fingerprint: string
  readonly laneId: string
  readonly childId: string
}

export interface AssignmentCheckpointLane {
  readonly id: string
  readonly owner: string
  readonly scope: readonly string[]
  readonly mode: 'read' | 'write'
  readonly root?: string
  readonly fingerprint?: string
}

export interface AssignmentResolverContext {
  readonly auth: HostAuth
  readonly expected: AssignmentExpectedAuthority
  readonly checkpoint?: {
    readonly checkpointId: string
    readonly lanes: readonly AssignmentCheckpointLane[]
  }
  readonly confirmedLive: Readonly<
    Record<
      string,
      { readonly childId: string; readonly runId: string; readonly root: string } | undefined
    >
  >
  readonly consumedAssignments?: ReadonlySet<string>
}

export interface ResolverDecision {
  readonly accepted: boolean
  readonly reason?: string
}

export interface ResolverOutcome {
  readonly workflows: ResolverDecision
  readonly goalContinuity: ResolverDecision
}

function sameScope(left: readonly string[], right: readonly string[]): boolean {
  return JSON.stringify([...left].sort()) === JSON.stringify([...right].sort())
}

function tagMatchesBinding(binding: StandaloneAssignmentBinding): boolean {
  const tags = startTagsOf({ description: binding.tag })
  if (tags.length !== 1) return false
  const tag = tags[0]
  if (tag === undefined) return false
  if (binding.parentPlanKey !== undefined) {
    const plan = PLAN_LANE_ID.exec(binding.parentPlanKey)
    if (plan === null || tag.kind !== 'plan') return false
    return tag.change === plan[1] && tag.n === Number(plan[2])
  }
  if (PLAN_LANE_ID.test(binding.laneId)) {
    const plan = PLAN_LANE_ID.exec(binding.laneId)
    return (
      plan !== null && tag.kind === 'plan' && tag.change === plan[1] && tag.n === Number(plan[2])
    )
  }
  return tagNamesLane(tag, binding.checkpointId, { id: binding.laneId })
}

function validateBinding(
  signed: SignedStandaloneBinding | undefined,
  context: AssignmentResolverContext,
): ResolverDecision {
  if (signed === undefined) return { accepted: false, reason: 'NO_ASSIGNMENT_BINDING' }
  const { binding, signature } = signed
  if (!context.auth.verify(ASSIGNMENT_BINDING_DOMAIN, binding, signature)) {
    return { accepted: false, reason: 'FORGED_ASSIGNMENT_BINDING' }
  }
  if (binding.checkpointId !== probeCheckpointIdFor(binding.rootSessionId, binding.originTurn)) {
    return { accepted: false, reason: 'CHECKPOINT_ID_MISMATCH' }
  }
  const expected = context.expected
  if (
    binding.rootSessionId !== expected.rootSessionId ||
    binding.generation !== expected.generation ||
    binding.scopeRevision !== expected.scopeRevision ||
    binding.owner !== expected.owner ||
    binding.mode !== expected.mode ||
    !sameScope(binding.scope, expected.scope) ||
    foldPath(binding.root) !== foldPath(expected.root) ||
    binding.fingerprint !== expected.fingerprint ||
    binding.laneId !== expected.laneId ||
    binding.childId !== expected.childId
  ) {
    return { accepted: false, reason: 'ASSIGNMENT_STALE' }
  }
  const live = context.confirmedLive[binding.assignmentId]
  if (
    live === undefined ||
    live.childId !== binding.childId ||
    live.runId !== binding.runId ||
    foldPath(live.root) !== foldPath(binding.root)
  ) {
    return { accepted: false, reason: 'UNCONFIRMED_OR_EXITED_CHILD' }
  }
  if (context.consumedAssignments?.has(binding.assignmentId) === true) {
    return { accepted: false, reason: 'REPLAYED_ASSIGNMENT' }
  }
  if (!tagMatchesBinding(binding)) {
    return { accepted: false, reason: 'TAG_MISMATCH' }
  }
  const checkpoint = context.checkpoint
  if (checkpoint !== undefined) {
    const lane = checkpoint.lanes.find((entry) => entry.id === binding.laneId)
    if (
      lane !== undefined &&
      (lane.owner !== binding.owner ||
        lane.mode !== binding.mode ||
        !sameScope(lane.scope, binding.scope) ||
        (lane.root !== undefined && foldPath(lane.root) !== foldPath(binding.root)) ||
        (lane.fingerprint !== undefined && lane.fingerprint !== binding.fingerprint))
    ) {
      return { accepted: false, reason: 'CHECKPOINT_CONTRADICTION' }
    }
  }
  return { accepted: true }
}

/**
 * Both assignment resolvers share the authenticated binding source. They
 * return independent decision records so a probe can assert each one alone.
 */
export function resolveAssignmentBinding(
  signed: SignedStandaloneBinding | undefined,
  context: AssignmentResolverContext,
): ResolverOutcome {
  const decision = validateBinding(signed, context)
  return {
    workflows: { ...decision },
    goalContinuity: { ...decision },
  }
}

export function resolvedBindingTag(checkpointId: string, lane: { readonly id: string }): string {
  return PLAN_LANE_ID.test(lane.id)
    ? planLaneTag(lane.id.split('#')[0] ?? '', { n: Number(lane.id.split('#')[1]) })
    : checkpointLaneTag(checkpointId, lane)
}
