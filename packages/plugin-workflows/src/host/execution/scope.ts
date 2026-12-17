import { createHash } from 'node:crypto'
import {
  type AssessmentTrigger,
  type AssessmentTriggerKind,
  type AssignmentAttempt,
  type AuthorizationRecord,
  type AuthorizationSourceKind,
  type AuthorizedOutcome,
  type BottleneckRecord,
  type CompletionBoundary,
  type ContinuousExecutionConfig,
  type ContinuousExecutionConfigIssue,
  EMPTY_EXECUTION_REGISTRY,
  type ExecutableUnit,
  type ExecutionError,
  type ExecutionFailureCode,
  type ExecutionLane,
  type ExecutionRegistryState,
  type ExecutionResponse,
  type ExecutionState,
  type ExecutionSummary,
  executionIdFor,
  resolveContinuousExecutionConfig,
  type ScopeInput,
} from './contracts.js'
import { applyDurableStop } from './stop.js'

/**
 * Scope intake, authorization reconciliation and the narrow execution facade
 * used by the workflows tool and Host. The in-memory implementation is the
 * reference adapter for tests; persistent state and the scheduler attach through
 * `ExecutionHooks` and the exported `ExecutionService` interface.
 */

const CHANGE_NAME = /^[a-z0-9][a-z0-9-]*$/u
const MAX_GAPS = 16
const MAX_DESCRIPTION = 300
const MAX_MESSAGE = 500
const MAX_COUNTED = 64
const REPOSITORY_WRITING_CEILING = 8
const COMPLETION_RANK: Readonly<Record<CompletionBoundary, number>> = {
  implement: 0,
  archive: 1,
  integrate: 2,
}

/** Persisted intake facts kept alongside the execution registry state. */
export interface ProcessedOwnerEvent {
  readonly scopeRevision: number
  readonly authorizationId: string
}

export interface PendingIntakeObligation {
  readonly message: string
  readonly rootSessionId: string
  readonly workspaceId: string
  readonly repositoryId: string
  readonly observedAt: number
  readonly eventId?: string
  readonly goalEpoch?: string
  readonly details?: Readonly<Record<string, unknown>>
}

export type ScopeRegistryState = ExecutionRegistryState & {
  readonly processedOwnerEvents?: Readonly<Record<string, ProcessedOwnerEvent>>
  readonly pendingIntakes?: Readonly<Record<string, PendingIntakeObligation>>
  readonly eventSequence?: number
}

export type ChildDelegationPolicy = 'allowed' | 'forbidden'

export type ScopeAuthorizationRecord = AuthorizationRecord & {
  readonly childDelegation?: ChildDelegationPolicy
  /** Standalone task unit ids mixed into an authorization that also has change units. */
  readonly taskUnits?: readonly string[]
}

/**
 * Resolve continuousExecution settings. The base contract treats an explicit
 * null field as omitted through `??`; Host validation must refuse it instead.
 */
export function resolveContinuousExecutionSettings(
  value: unknown,
):
  | { readonly ok: true; readonly config: ContinuousExecutionConfig }
  | { readonly ok: false; readonly issue: ContinuousExecutionConfigIssue } {
  if (isRecord(value)) {
    for (const field of ['enabled', 'maxWriteLanes', 'assessmentIntervalSeconds'] as const) {
      if (Object.hasOwn(value, field) && value[field] === null) {
        return {
          ok: false,
          issue: {
            field: `continuousExecution.${field}`,
            message: `workflows continuousExecution.${field} must not be null`,
          },
        }
      }
    }
  }
  return resolveContinuousExecutionConfig(value)
}

export interface ChangePlanFact {
  readonly tasks: readonly { readonly id: string; readonly text: string }[]
  readonly paths: readonly string[]
}

/** Host-owned read of accepted plan facts; tests pass an in-memory copy. */
export interface ScopeResolver {
  activeChanges(workspace: string): Promise<readonly string[]> | readonly string[]
  readChange(
    workspace: string,
    change: string,
  ): Promise<ChangePlanFact | undefined> | ChangePlanFact | undefined
}

export type OwnerProvenance =
  | AuthorizationSourceKind
  | 'user_role'
  | 'delegated_message'
  | 'settlement_notice'
  | 'injected_context'
  | 'model_output'

export interface OwnerEventInput {
  readonly eventId: string
  readonly sourceKind: OwnerProvenance
  readonly rootSessionId: string
  readonly originTurn: number
  readonly workspaceId: string
  readonly repositoryId: string
  readonly goalEpoch?: string
  readonly text?: string
  readonly scope?: ScopeInput
  readonly completion?: CompletionBoundary
  readonly parallel?: boolean
}

export type OwnerIntakeResult =
  | {
      readonly status: 'authorized'
      readonly authorization: AuthorizationRecord
      readonly executionId: string
      readonly scopeRevision: number
      readonly created: boolean
    }
  | { readonly status: 'ignored'; readonly reason: string }
  | {
      readonly status: 'unresolved'
      readonly code: 'OWNER_DECISION_REQUIRED' | 'SCOPE_REVISION_STALE' | 'SCOPE_NOT_AUTHORIZED'
      readonly message: string
      readonly details: Readonly<Record<string, unknown>>
    }

export interface ExecutionCaller {
  readonly sessionId: string
  readonly workspace: string
  readonly repositoryId?: string
  readonly originTurn?: number
  readonly goalEpoch?: string
  /** Host-pinned authorization identity and revision, when supplied. */
  readonly authorizationId?: string
  readonly authorizationRevision?: number
}

export interface ExecutionBeginInput {
  readonly scope: ScopeInput
  readonly completion: CompletionBoundary
  readonly parallel?: boolean
}

export interface ExecutionStatusInput {
  readonly executionId: string
}

export interface ExecutionStopInput {
  readonly executionId: string
}

export interface ExecutionBeginResult {
  readonly executionId: string
  readonly authorizationId: string
  readonly scopeRevision: number
  readonly state: ExecutionState
  readonly scope: ScopeInput
  readonly completion: CompletionBoundary
  readonly parallel: boolean
  readonly writingLimit: number
  readonly maxWriteLanes: number
  readonly assessmentIntervalSeconds: number
  readonly outcomes: readonly AuthorizedOutcome[]
  readonly units: readonly ExecutableUnit[]
  readonly lanes: readonly ExecutionLane[]
}

export interface ExecutionCoverage {
  readonly total: number
  readonly completed: number
  readonly active: number
  readonly planned: number
  readonly remaining: number
}

export interface ExecutionCapacity {
  readonly writingLimit: number
  readonly maxWriteLanes: number
  readonly activeWriters: number
  readonly reservedWriters: number
  readonly availableWriters: number
}

export interface ExecutionStatusResult {
  readonly executionId: string
  readonly authorizationId: string
  readonly rootSessionId: string
  readonly workspaceId: string
  readonly repositoryId: string
  readonly scopeRevision: number
  readonly state: ExecutionState
  readonly completion: CompletionBoundary
  readonly parallel: boolean
  readonly writingLimit: number
  readonly maxWriteLanes: number
  readonly assessmentIntervalSeconds: number
  readonly outcomes: readonly AuthorizedOutcome[]
  readonly units: readonly ExecutableUnit[]
  readonly lanes: readonly ExecutionLane[]
  readonly assessmentsDue: readonly AssessmentTrigger[]
  readonly lastAssessmentAt?: number
  readonly nextAssessmentAt?: number | null
  readonly bottleneckIds: readonly string[]
  readonly generation: number
  readonly cancellationGeneration: number
  readonly coverage: ExecutionCoverage
  readonly capacity: ExecutionCapacity
  readonly unitCounts: {
    readonly total: number
    readonly completed: number
    readonly active: number
    readonly remaining: number
  }
  readonly assignments: readonly AssignmentAttempt[]
  readonly blockers: readonly BottleneckRecord[]
  readonly remedies: readonly string[]
  readonly idleReasons: readonly string[]
  readonly decisionNeeds: readonly string[]
}

export interface ExecutionStopResult {
  readonly executionId: string
  readonly state: ExecutionState
  readonly admissionEnabled: false
  readonly cancellationRequested: boolean
  readonly preservedWorktrees: readonly string[]
}

/** Persistence and manager seams for the execution facade. */
export interface ExecutionHooks {
  readonly now?: () => number
  /** Persist the registry after every committed mutation. */
  readonly persist?: (state: ExecutionRegistryState) => void | Promise<void>
  /** Dispatch/manager hook, called only after an authorized begin reconciles. */
  readonly admit?: (
    summary: ExecutionSummary,
    authorization: AuthorizationRecord,
  ) => void | Promise<void>
  /** Direct stop path, called once on the first accepted stop. */
  readonly onStop?: (result: ExecutionStopResult) => void | Promise<void>
}

export interface ExecutionService {
  readonly config: ContinuousExecutionConfig
  readonly enabled: boolean
  recordOwnerEvent(event: OwnerEventInput): Promise<OwnerIntakeResult>
  begin(
    caller: ExecutionCaller,
    input: ExecutionBeginInput,
  ): Promise<ExecutionResponse<ExecutionBeginResult>>
  status(
    caller: ExecutionCaller,
    input: ExecutionStatusInput,
  ): Promise<ExecutionResponse<ExecutionStatusResult>>
  stop(
    caller: ExecutionCaller,
    input: ExecutionStopInput,
  ): Promise<ExecutionResponse<ExecutionStopResult>>
  recordMilestone?(
    executionId: string,
    kind: AssessmentTriggerKind,
    observedAt?: number,
    attemptKey?: string,
  ): Promise<ExecutionResponse<ExecutionSummary>>
  dispose?(): void | Promise<void>
}

export interface ExecutionServiceOptions {
  readonly config: ContinuousExecutionConfig
  readonly resolver: ScopeResolver
  readonly now?: () => number
  readonly hooks?: ExecutionHooks
  /** Restore a persisted registry, for restart/disabled-read checks. */
  readonly state?: ExecutionRegistryState
}

function bounded(text: string, max: number): string {
  const single = text.replace(/\s+/gu, ' ').trim()
  return single.length <= max ? single : `${single.slice(0, max - 1)}…`
}

function hashOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function canonicalPath(raw: string): string | undefined {
  const normalized = raw.trim().replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
  if (normalized === '' || normalized.includes('\0')) return undefined
  if (normalized.startsWith('/') || /^[A-Za-z]:\//u.test(normalized)) return undefined
  const parts = normalized.split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return undefined
  return parts.join('/')
}

function normalizeScope(
  raw: unknown,
):
  | { readonly ok: true; readonly scope: ScopeInput }
  | { readonly ok: false; readonly message: string } {
  if (!isRecord(raw)) return { ok: false, message: 'scope must be an object' }
  if (raw.kind === 'changes') {
    if (Object.keys(raw).some((key) => key !== 'kind' && key !== 'changes')) {
      return { ok: false, message: 'scope with kind changes has unknown fields' }
    }
    if (!Array.isArray(raw.changes) || raw.changes.length === 0) {
      return { ok: false, message: 'scope.changes must be a non-empty array of change names' }
    }
    const changes: string[] = []
    for (const entry of raw.changes) {
      if (typeof entry !== 'string' || !CHANGE_NAME.test(entry)) {
        return { ok: false, message: 'scope.changes entries must be plain kebab-case change names' }
      }
      if (!changes.includes(entry)) changes.push(entry)
    }
    return { ok: true, scope: { kind: 'changes', changes: changes.sort() } }
  }
  if (raw.kind === 'active_changes') {
    if (Object.keys(raw).some((key) => key !== 'kind')) {
      return { ok: false, message: 'scope with kind active_changes has unknown fields' }
    }
    return { ok: true, scope: { kind: 'active_changes' } }
  }
  if (raw.kind === 'task') {
    if (
      Object.keys(raw).some((key) => key !== 'kind' && key !== 'description' && key !== 'paths')
    ) {
      return { ok: false, message: 'scope with kind task has unknown fields' }
    }
    if (typeof raw.description !== 'string' || raw.description.trim() === '') {
      return { ok: false, message: 'scope.description must be a non-empty string' }
    }
    if (raw.description.length > MAX_DESCRIPTION) {
      return {
        ok: false,
        message: `scope.description must be at most ${String(MAX_DESCRIPTION)} characters`,
      }
    }
    if (!Array.isArray(raw.paths) || raw.paths.length === 0) {
      return {
        ok: false,
        message: 'scope.paths must be a non-empty array of repository-relative paths',
      }
    }
    const paths: string[] = []
    for (const entry of raw.paths) {
      if (typeof entry !== 'string') {
        return { ok: false, message: 'scope.paths entries must be repository-relative paths' }
      }
      const path = canonicalPath(entry)
      if (path === undefined) {
        return {
          ok: false,
          message: 'scope.paths entries must be canonical repository-relative paths',
        }
      }
      if (!paths.includes(path)) paths.push(path)
    }
    return {
      ok: true,
      scope: {
        kind: 'task',
        description: raw.description.trim(),
        paths: paths.sort(),
      },
    }
  }
  return { ok: false, message: 'scope.kind must be changes, active_changes, or task' }
}

interface ResolvedInventory {
  readonly scopeKind: ScopeInput['kind']
  readonly outcomes: readonly AuthorizedOutcome[]
  readonly units: readonly ExecutableUnit[]
  readonly allowedPaths: Readonly<Record<string, readonly string[]>>
  readonly planDigest: string
}

function resolveChangesFacts(
  facts: readonly { readonly change: string; readonly fact: ChangePlanFact }[],
): ResolvedInventory {
  const outcomes: AuthorizedOutcome[] = []
  const units: ExecutableUnit[] = []
  const allowedPaths: Record<string, readonly string[]> = {}
  const digestChanges: Array<Record<string, unknown>> = []
  for (const { change, fact } of [...facts].sort((left, right) =>
    left.change.localeCompare(right.change),
  )) {
    const tasks = fact.tasks
      .map((task) => ({ id: task.id.trim(), text: bounded(task.text, MAX_DESCRIPTION) }))
      .filter((task) => task.id !== '')
      .sort((left, right) => left.id.localeCompare(right.id))
    const paths: string[] = []
    for (const raw of fact.paths) {
      const path = canonicalPath(raw)
      if (path === undefined) continue
      if (!paths.includes(path)) paths.push(path)
    }
    paths.sort()
    outcomes.push({ id: change, description: `Implement change ${change}` })
    units.push({
      id: change,
      change,
      tasks: tasks.map((task) => task.id),
      paths,
    })
    allowedPaths[change] = paths
    digestChanges.push({ change, tasks, paths })
  }
  return {
    scopeKind: 'changes',
    outcomes,
    units,
    allowedPaths,
    planDigest: hashOf({ changes: digestChanges }),
  }
}

async function resolveScopeInput(
  resolver: ScopeResolver,
  workspace: string,
  raw: unknown,
): Promise<
  | { readonly ok: true; readonly inventory: ResolvedInventory; readonly scope: ScopeInput }
  | { readonly ok: false; readonly message: string }
> {
  const normalized = normalizeScope(raw)
  if (!normalized.ok) return normalized
  const scope = normalized.scope
  if (scope.kind === 'task') {
    const unitId = `task-${hashOf({ description: scope.description, paths: scope.paths }).slice(0, 12)}`
    const allowedPaths = { [unitId]: scope.paths }
    const outcomes = [{ id: unitId, description: scope.description }]
    const units = [{ id: unitId, tasks: [], paths: scope.paths }]
    return {
      ok: true,
      scope,
      inventory: {
        scopeKind: 'task',
        outcomes,
        units,
        allowedPaths,
        planDigest: hashOf({ task: { description: scope.description, paths: scope.paths } }),
      },
    }
  }
  let changes: string[]
  if (scope.kind === 'active_changes') {
    changes = [...new Set(await resolver.activeChanges(workspace))].filter((name) =>
      CHANGE_NAME.test(name),
    )
    if (changes.length === 0) {
      return { ok: false, message: 'no active OpenSpec change is available to authorize' }
    }
  } else {
    changes = [...scope.changes]
  }
  const facts: Array<{ readonly change: string; readonly fact: ChangePlanFact }> = []
  for (const change of changes) {
    const fact = await resolver.readChange(workspace, change)
    if (fact === undefined) {
      return {
        ok: false,
        message: `change "${change}" is not present in the workspace`,
      }
    }
    facts.push({ change, fact })
  }
  const resolved = resolveChangesFacts(facts)
  return {
    ok: true,
    scope:
      scope.kind === 'active_changes'
        ? { kind: 'active_changes' }
        : { kind: 'changes', changes: resolved.units.map((unit) => unit.change ?? unit.id) },
    inventory: {
      ...resolved,
      scopeKind: scope.kind === 'active_changes' ? 'active_changes' : 'changes',
    },
  }
}

function outcomeDigestOf(
  inventory: ResolvedInventory,
  completion: CompletionBoundary,
  parallel: boolean,
  childDelegation: ChildDelegationPolicy = 'allowed',
): string {
  return hashOf({
    scopeKind: inventory.scopeKind,
    outcomes: inventory.outcomes,
    units: inventory.units.map((unit) => unit.id),
    allowedPaths: inventory.allowedPaths,
    planDigest: inventory.planDigest,
    completion,
    parallel,
    childDelegation,
  })
}

function authorizationDigestOf(authorization: AuthorizationRecord): string {
  return hashOf({
    scopeKind: authorization.scopeKind,
    outcomes: authorization.outcomes,
    units: authorization.units,
    allowedPaths: authorization.allowedPaths,
    planDigest: authorization.planDigest ?? '',
    completion: authorization.completion,
    parallel: authorization.parallel,
    childDelegation: (authorization as ScopeAuthorizationRecord).childDelegation ?? 'allowed',
  })
}

interface DelegationRestriction {
  readonly parallel: boolean
  readonly childDelegation: ChildDelegationPolicy
  readonly explicitRestriction: boolean
  readonly explicitRelaxation: boolean
}

function parseDelegationRestriction(text: string | undefined): DelegationRestriction {
  if (text === undefined) {
    return {
      parallel: true,
      childDelegation: 'allowed',
      explicitRestriction: false,
      explicitRelaxation: false,
    }
  }
  if (
    /\b(?:no|without|never|don't|do\s+not)\s+(?:use\s+)?(?:any\s+)?(?:subagents?|child(?:ren)?|delegat\w*|helpers?|parallelism)\b/iu.test(
      text,
    )
  ) {
    return {
      parallel: false,
      childDelegation: 'forbidden',
      explicitRestriction: true,
      explicitRelaxation: false,
    }
  }
  if (
    /\b(?:alone|lead[- ]only|single[- ]agent|one\s+agent|sequentially|by\s+yourself|yourself)\b/iu.test(
      text,
    )
  ) {
    return {
      parallel: false,
      childDelegation: 'allowed',
      explicitRestriction: true,
      explicitRelaxation: false,
    }
  }
  const relaxation =
    /\b(?:(?:you\s+)?(?:may|can)\s+(?:now\s+)?(?:use\s+|spawn\s+|delegate\s+to\s+)?(?:subagents?|children|helpers?|parallel\w*)|(?:subagents?|children|delegation|parallel\w*)\s+(?:are|is)\s+(?:now\s+)?(?:allowed|permitted|okay|fine)|(?:allow|permit|enable)\s+(?:subagents?|children|delegation|parallel\w*)|(?:lift|relax|remove)\s+(?:the\s+)?(?:\w+\s+)?restriction\b|feel\s+free\s+to\s+(?:use\s+)?(?:subagents?|delegate|parallelize))\b/iu.test(
      text,
    )
  return {
    parallel: true,
    childDelegation: 'allowed',
    explicitRestriction: false,
    explicitRelaxation: relaxation,
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

const IMPLEMENTATION_VERB =
  /\b(implement|build|complete|finish|ship|deliver|fix|add|update|refactor|create|remove|rename|migrate|repair|patch|optimi[sz]e|correct|rewrite|replace|apply)\b/iu
const IMPLEMENTATION_PROHIBITION =
  /\b(?:do\s+not|don't|never|must\s+not|should\s+not|cannot|can't)\s+(?:implement|apply|archive|propose|explore|make\s+(?:any\s+)?changes?|edit|modify|write\s+(?:any\s+)?code|change\s+(?:any\s+)?(?:files?|code)|start\s+(?:implement\w*|coding))\b|\bwithout\s+(?:implementing|making\s+(?:any\s+)?changes?|editing|writing\s+code)\b|\bno\s+implementation\b/iu
const RESEARCH_PREFIX =
  /^\s*(?:(?:could|can|would|will)\s+you\s+(?:please\s+)?|please\s+)?(?:explain|describe|research|investigate|analy[sz]e|review|compare|summari[sz]e|discuss|tell\s+me|show\s+me|list|what|why|how|where|which|when|propose|suggest|outline|plan|design)\b/iu
const RESEARCH_VERB =
  /\b(?:explain|describe|research|investigate|analy[sz]e|compare|summari[sz]e|discuss|how\s+(?:to|do|should|can|would)|what\s+(?:is|are|would|should)|why\b|which\b|options?\s+for|propose|suggest)\b/iu
const IMPLEMENTATION_DIRECTIVE =
  /^\s*(?:(?:and|also|then|now|first|please|kindly|go\s+ahead\s+and|i\s+need\s+you\s+to|i\s+want\s+you\s+to|you\s+should|you\s+must|(?:could|can|would|will)\s+you\s+(?:please\s+)?)\s+)*(?:implement|build|complete|finish|ship|deliver|fix|add|update|refactor|create|remove|rename|migrate|repair|patch|optimi[sz]e|correct|rewrite|replace)\b/iu
const OPENSPEC_COMMAND = /(?:^|[\s`"'(])\/?openspec-[a-z][a-z-]*\b/iu
const ARCHIVE_REQUEST =
  /(?:^|[\s`"'(])\/?openspec-archive(?:-change)?\b|^\s*(?:please\s+)?archive\b/iu
const EXPLICIT_BOUNDARY_REVISION =
  /\b(?:(?:only|just)\s+(?:implement|do|work\s+on|handle)|(?:drop|remove|cancel|exclude|defer|out\s+of\s+scope|no\s+longer|stop\s+work(?:ing)?\s+on))\b/iu
const NEGATED_BOUNDARY_REVISION =
  /\b(?:do\s+not|don't|never|must\s+not|should\s+not|cannot|can't|without)\s+(?:drop|remove|cancel|exclude|defer|stop\s+working\s+on)\b/giu
const READ_ONLY_REFERENCE =
  /\b(?:read[- ]?only|reference\s+only|only\s+(?:as\s+)?(?:a\s+)?(?:read[- ]?only\s+)?(?:reference|context)|for\s+reference|(?:do\s+not|don't|never)\s+(?:modify|edit|change|write|touch)|without\s+(?:modifying|editing|changing))\b/iu

function explicitBoundaryRevision(text: string): boolean {
  return EXPLICIT_BOUNDARY_REVISION.test(text.replace(NEGATED_BOUNDARY_REVISION, ' '))
}
const STANDALONE_PATH =
  /(?:^|[\s`"'(])((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]*\/?|[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|mdx|css|scss|html|py|rs|go|yml|yaml|toml|txt))\b/gu
const PATH_EXTENSION =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|mdx|css|scss|html|py|rs|go|yml|yaml|toml|txt)$/iu

function standalonePaths(text: string): string[] {
  const paths: string[] = []
  for (const match of text.matchAll(STANDALONE_PATH)) {
    const raw = (match[1] ?? '').replace(/[.,;:!?]+$/u, '')
    const path = canonicalPath(raw)
    if (path === undefined) continue
    if (!raw.includes('/') && !PATH_EXTENSION.test(raw)) continue
    if (!paths.includes(path)) paths.push(path)
  }
  return paths.sort()
}

function writableStandalonePaths(text: string): string[] {
  const paths: string[] = []
  for (const clause of text.split(/(?<=[.!?;])\s+/u)) {
    if (READ_ONLY_REFERENCE.test(clause)) continue
    for (const path of standalonePaths(clause)) {
      if (!paths.includes(path)) paths.push(path)
    }
  }
  return paths.sort()
}

function matchingPendingKey(
  pending: Readonly<Record<string, PendingIntakeObligation>> | undefined,
  event: OwnerEventInput,
): string | undefined {
  if (pending === undefined) return undefined
  for (const [key, entry] of Object.entries(pending)) {
    if (
      entry.rootSessionId === event.rootSessionId &&
      (entry.workspaceId === event.workspaceId || entry.repositoryId === event.repositoryId) &&
      (event.goalEpoch === undefined ||
        entry.goalEpoch === undefined ||
        entry.goalEpoch === event.goalEpoch ||
        entry.goalEpoch.split(':')[0] === event.goalEpoch.split(':')[0])
    ) {
      return key
    }
  }
  return undefined
}

async function parseOwnerText(
  resolver: ScopeResolver,
  workspace: string,
  text: string,
): Promise<
  | { readonly kind: 'ignored'; readonly reason: string }
  | { readonly kind: 'unresolved'; readonly message: string }
  | { readonly kind: 'scope'; readonly scope: ScopeInput }
> {
  const trimmed = text.trim()
  if (trimmed === '') {
    return { kind: 'ignored', reason: 'the owner message is not an implementation request' }
  }
  if (IMPLEMENTATION_PROHIBITION.test(trimmed)) {
    return { kind: 'ignored', reason: 'the owner message explicitly prohibits implementation' }
  }
  const research =
    RESEARCH_PREFIX.test(trimmed) &&
    !/\b(?:and|then|also)\s+(?:implement|build|complete|finish|ship|deliver)\b/iu.test(trimmed)
  if (research) {
    return {
      kind: 'ignored',
      reason: 'the owner message asks for explanation or research, not implementation',
    }
  }
  const command = OPENSPEC_COMMAND.test(trimmed)
  const verb = IMPLEMENTATION_VERB.test(trimmed)
  if (!command && (!verb || !IMPLEMENTATION_DIRECTIVE.test(trimmed))) {
    if (/\?\s*$/u.test(trimmed) || RESEARCH_VERB.test(trimmed)) {
      return {
        kind: 'ignored',
        reason:
          'the owner message asks a question or requests research, not an unambiguous implementation directive',
      }
    }
  }
  if (/\bactive\s+changes?\b/iu.test(trimmed)) {
    return { kind: 'scope', scope: { kind: 'active_changes' } }
  }
  const active = [...new Set(await resolver.activeChanges(workspace))].filter((name) =>
    CHANGE_NAME.test(name),
  )
  const matched = active
    .map((name) => {
      const match = new RegExp(`(^|[^a-z0-9-])${escapeRegExp(name)}([^a-z0-9-]|$)`, 'iu').exec(
        trimmed,
      )
      return { name, index: match === null ? Number.POSITIVE_INFINITY : match.index }
    })
    .filter((entry) => Number.isFinite(entry.index))
    .sort((left, right) => left.index - right.index || left.name.localeCompare(right.name))
    .map((entry) => entry.name)
  if (matched.length > 0) {
    return { kind: 'scope', scope: { kind: 'changes', changes: matched } }
  }
  const paths = writableStandalonePaths(trimmed)
  if (paths.length > 0) {
    return {
      kind: 'scope',
      scope: { kind: 'task', description: bounded(trimmed, MAX_DESCRIPTION), paths },
    }
  }
  if (!command && !verb) {
    return { kind: 'ignored', reason: 'the owner message is not an implementation request' }
  }
  return {
    kind: 'unresolved',
    message: 'the owner request does not identify a known active change or standalone write paths',
  }
}

async function parseClarificationScope(
  resolver: ScopeResolver,
  workspace: string,
  text: string,
): Promise<ScopeInput | undefined> {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  if (/\bactive\s+changes?\b/iu.test(trimmed)) return { kind: 'active_changes' }
  const active = [...new Set(await resolver.activeChanges(workspace))].filter((name) =>
    CHANGE_NAME.test(name),
  )
  const matched = active
    .map((name) => {
      const match = new RegExp(`(^|[^a-z0-9-])${escapeRegExp(name)}([^a-z0-9-]|$)`, 'iu').exec(
        trimmed,
      )
      return { name, index: match === null ? Number.POSITIVE_INFINITY : match.index }
    })
    .filter((entry) => Number.isFinite(entry.index))
    .sort((left, right) => left.index - right.index || left.name.localeCompare(right.name))
    .map((entry) => entry.name)
  if (matched.length > 0) return { kind: 'changes', changes: matched }
  const paths = writableStandalonePaths(trimmed)
  if (paths.length > 0) {
    return {
      kind: 'task',
      description: bounded(trimmed, MAX_DESCRIPTION),
      paths,
    }
  }
  return undefined
}

function gapDetails(
  gaps: readonly { readonly id: string; readonly description: string }[],
): Readonly<Record<string, unknown>> {
  const boundedGaps = gaps.slice(0, MAX_GAPS).map((gap) => ({
    id: bounded(gap.id, 120),
    description: bounded(gap.description, 160),
  }))
  return {
    gaps: boundedGaps,
    ...(gaps.length > boundedGaps.length ? { omittedGaps: gaps.length - boundedGaps.length } : {}),
  }
}

export function executionError(
  code: ExecutionFailureCode,
  message: string,
  options: {
    readonly executionId?: string | null
    readonly laneId?: string | null
    readonly retryable?: boolean
    readonly requiresOwner?: boolean
    readonly details?: Readonly<Record<string, unknown>>
  } = {},
): ExecutionError {
  return {
    code,
    message: bounded(message, MAX_MESSAGE),
    executionId: options.executionId ?? null,
    laneId: options.laneId ?? null,
    retryable: options.retryable ?? false,
    requiresOwner: options.requiresOwner ?? false,
    details: options.details ?? {},
  }
}

export function executionFailure<T = never>(
  code: ExecutionFailureCode,
  message: string,
  options: Parameters<typeof executionError>[2] = {},
): ExecutionResponse<T> {
  return { ok: false, error: executionError(code, message, options) }
}

function laneIdFor(unit: ExecutableUnit): string {
  if (unit.change !== undefined) return `${unit.change}#1`
  return unit.id
}

function buildLanes(
  executionId: string,
  authorization: AuthorizationRecord,
  units: readonly ExecutableUnit[],
): ExecutionLane[] {
  return units.slice(0, MAX_COUNTED).map((unit) => {
    const kind = unit.change === undefined ? 'adhoc' : 'plan'
    const paths = authorization.allowedPaths[unit.id] ?? unit.paths
    const lane: ExecutionLane = {
      id: laneIdFor(unit),
      executionId,
      unitId: unit.id,
      kind,
      state: 'planned',
      taskCoverage: unit.tasks.slice(0, MAX_COUNTED),
      paths: paths.slice(0, MAX_COUNTED),
      mode: 'write',
      dependencies: [],
      fingerprint: hashOf({ unitId: unit.id, kind, tasks: unit.tasks, paths }),
    }
    return lane
  })
}

function buildExecutionSummary(
  authorization: AuthorizationRecord,
  units: readonly ExecutableUnit[],
  config: ContinuousExecutionConfig,
  now: number,
  triggers: readonly AssessmentTrigger[],
  previous?: ExecutionSummary,
): ExecutionSummary {
  const executionId = executionIdFor(authorization)
  const writingLimit = Math.min(config.maxWriteLanes, REPOSITORY_WRITING_CEILING)
  return {
    executionId,
    authorizationId: authorization.authorizationId,
    rootSessionId: authorization.rootSessionId,
    workspaceId: authorization.workspaceId,
    repositoryId: authorization.repositoryId,
    scopeRevision: authorization.scopeRevision,
    state: 'planning',
    completion: authorization.completion,
    parallel: authorization.parallel,
    writingLimit,
    maxWriteLanes: config.maxWriteLanes,
    assessmentIntervalSeconds: config.assessmentIntervalSeconds,
    outcomes: authorization.outcomes.slice(0, MAX_COUNTED),
    units: units.slice(0, MAX_COUNTED),
    lanes: buildLanes(executionId, authorization, units),
    assessmentsDue: triggers.slice(0, MAX_COUNTED),
    ...(previous?.lastAssessmentAt === undefined
      ? {}
      : { lastAssessmentAt: previous.lastAssessmentAt }),
    nextAssessmentAt: now + config.assessmentIntervalSeconds * 1000,
    bottleneckIds: previous?.bottleneckIds ?? [],
    generation: authorization.generation,
    cancellationGeneration: previous?.cancellationGeneration ?? 0,
  }
}

function effectiveScope(authorization: AuthorizationRecord): ScopeInput {
  if (authorization.scopeKind === 'task') {
    return {
      kind: 'task',
      description: authorization.outcomes[0]?.description ?? '',
      paths: authorization.allowedPaths[authorization.units[0] ?? ''] ?? [],
    }
  }
  if (authorization.scopeKind === 'active_changes') return { kind: 'active_changes' }
  return {
    kind: 'changes',
    changes: [...authorization.units],
  }
}

function pathWithin(path: string, allowed: string): boolean {
  return path === allowed || path.startsWith(`${allowed}/`)
}

function pathCovers(proposed: string, authorized: string): boolean {
  return proposed === authorized || authorized.startsWith(`${proposed}/`)
}

function rootKeyOf(values: {
  readonly rootSessionId?: string
  readonly sessionId?: string
  readonly workspaceId?: string
  readonly workspace?: string
  readonly repositoryId?: string
}): string {
  const session = values.rootSessionId ?? values.sessionId ?? ''
  const workspace = values.workspaceId ?? values.workspace ?? ''
  return `${session}\u0000${workspace}\u0000${values.repositoryId ?? workspace}`
}

export class InMemoryExecutionService implements ExecutionService {
  readonly config: ContinuousExecutionConfig
  readonly enabled: boolean
  private readonly resolver: ScopeResolver
  private readonly hooks: ExecutionHooks
  private registry: ScopeRegistryState
  private readonly latestByRoot = new Map<string, string>()
  private readonly admittedBegins = new Set<string>()
  private disposed = false

  constructor(options: ExecutionServiceOptions) {
    this.config = options.config
    this.enabled = options.config.enabled
    this.resolver = options.resolver
    this.hooks = options.hooks ?? {}
    this.registry = (options.state ?? EMPTY_EXECUTION_REGISTRY) as ScopeRegistryState
    for (const authorization of Object.values(this.registry.authorizations)) {
      if (authorization.rootSessionId === undefined) continue
      this.latestByRoot.set(rootKeyOf(authorization), authorization.authorizationId)
    }
  }

  private now(): number {
    return this.hooks.now?.() ?? Date.now()
  }

  private async commit(next: ScopeRegistryState): Promise<void> {
    this.registry = next
    await this.hooks.persist?.(next)
  }

  private authForRoot(key: string): AuthorizationRecord | undefined {
    const authorizationId = this.latestByRoot.get(key)
    return authorizationId === undefined ? undefined : this.registry.authorizations[authorizationId]
  }

  private async revalidatePlan(
    authorization: AuthorizationRecord,
  ): Promise<{ readonly ok: true } | { readonly ok: false }> {
    if (authorization.scopeKind === 'task') return { ok: true }
    const taskUnits = new Set((authorization as ScopeAuthorizationRecord).taskUnits ?? [])
    const changes = authorization.units.filter(
      (change) => CHANGE_NAME.test(change) && !taskUnits.has(change),
    )
    if (changes.length === 0) return { ok: false }
    const facts: Array<{ readonly change: string; readonly fact: ChangePlanFact }> = []
    for (const change of changes.sort()) {
      const fact = await this.resolver.readChange(authorization.workspaceId, change)
      if (fact === undefined) return { ok: false }
      facts.push({ change, fact })
    }
    const current = resolveChangesFacts(facts)
    return current.planDigest === authorization.planDigest ? { ok: true } : { ok: false }
  }

  private async makeAuthorization(input: {
    readonly event: OwnerEventInput
    readonly sourceEventId: string
    readonly sourceKind: AuthorizationSourceKind
    readonly inventory: ResolvedInventory
    readonly completion: CompletionBoundary
    readonly parallel: boolean
    readonly childDelegation: ChildDelegationPolicy
    readonly previous?: AuthorizationRecord
  }): Promise<AuthorizationRecord> {
    const { event, inventory, completion, parallel, childDelegation, previous } = input
    const authorizationId =
      previous?.authorizationId ??
      `auth-${hashOf({
        rootSessionId: event.rootSessionId,
        workspaceId: event.workspaceId,
        repositoryId: event.repositoryId,
        goalEpoch: event.goalEpoch ?? '',
      }).slice(0, 16)}`
    const scopeRevision = previous === undefined ? 1 : previous.scopeRevision + 1
    const generation = previous === undefined ? 1 : previous.generation + 1
    const authorization: ScopeAuthorizationRecord = {
      authorizationId,
      sourceKind: input.sourceKind,
      sourceEventId: input.sourceEventId,
      rootSessionId: event.rootSessionId,
      originTurn: event.originTurn,
      repositoryId: event.repositoryId,
      workspaceId: event.workspaceId,
      ...(event.goalEpoch === undefined ? {} : { goalEpoch: event.goalEpoch }),
      scopeRevision,
      scopeKind: inventory.scopeKind,
      outcomeDigest: outcomeDigestOf(inventory, completion, parallel, childDelegation),
      outcomes: inventory.outcomes,
      units: inventory.units.map((unit) => unit.id),
      allowedPaths: inventory.allowedPaths,
      planDigest: inventory.planDigest,
      completion,
      parallel,
      childDelegation,
      generation,
      ...(inventory.units.some((unit) => unit.change === undefined)
        ? {
            taskUnits: inventory.units
              .filter((unit) => unit.change === undefined)
              .map((unit) => unit.id)
              .sort(),
          }
        : {}),
    }
    return authorization
  }

  private async recordUnresolvedIntake(
    event: OwnerEventInput,
    key: string,
    code: 'OWNER_DECISION_REQUIRED' | 'SCOPE_NOT_AUTHORIZED',
    message: string,
    details: Readonly<Record<string, unknown>> = {},
  ): Promise<OwnerIntakeResult> {
    const pendingIntakes: Readonly<Record<string, PendingIntakeObligation>> = {
      ...(this.registry.pendingIntakes ?? {}),
      [key]: {
        message: bounded(message, MAX_MESSAGE),
        rootSessionId: event.rootSessionId,
        workspaceId: event.workspaceId,
        repositoryId: event.repositoryId,
        observedAt: this.now(),
        eventId: event.eventId,
        ...(event.goalEpoch === undefined ? {} : { goalEpoch: event.goalEpoch }),
        ...(Object.keys(details).length === 0 ? {} : { details }),
      },
    }
    await this.commit({
      ...this.registry,
      generation: this.registry.generation + 1,
      pendingIntakes,
    })
    return { status: 'unresolved', code, message, details }
  }

  private withoutPending(
    pending: Readonly<Record<string, PendingIntakeObligation>> | undefined,
    key: string | undefined,
  ): Readonly<Record<string, PendingIntakeObligation>> | undefined {
    if (pending === undefined || key === undefined || pending[key] === undefined) return pending
    const next = { ...pending }
    delete next[key]
    return next
  }

  async recordOwnerEvent(event: OwnerEventInput): Promise<OwnerIntakeResult> {
    if (this.disposed) return { status: 'ignored', reason: 'the execution service is disposed' }
    if (
      event.sourceKind !== 'direct_owner_event' &&
      event.sourceKind !== 'structured_owner_action' &&
      event.sourceKind !== 'authenticated_clarification'
    ) {
      return { status: 'ignored', reason: 'the event is not an authenticated owner event' }
    }
    if (!this.enabled) {
      return { status: 'ignored', reason: 'continuous execution is disabled' }
    }
    if (
      typeof event.eventId !== 'string' ||
      event.eventId.trim() === '' ||
      typeof event.rootSessionId !== 'string' ||
      event.rootSessionId.trim() === '' ||
      typeof event.workspaceId !== 'string' ||
      event.workspaceId.trim() === '' ||
      typeof event.repositoryId !== 'string' ||
      event.repositoryId.trim() === ''
    ) {
      return {
        status: 'unresolved',
        code: 'OWNER_DECISION_REQUIRED',
        message: 'the owner event has no authenticated session, workspace, or repository identity',
        details: {},
      }
    }
    const key = rootKeyOf(event)
    const eventKey = `${event.rootSessionId}\u0000${event.eventId}`
    let previous = this.authForRoot(key)
    const processedEvents = this.registry.processedOwnerEvents ?? {}
    const processed = processedEvents[eventKey]
    if (processed !== undefined) {
      if (previous === undefined || previous.scopeRevision > processed.scopeRevision) {
        return {
          status: 'unresolved',
          code: 'SCOPE_REVISION_STALE',
          message: 'the owner event was superseded by a newer authorized scope revision',
          details: { currentScopeRevision: previous?.scopeRevision ?? null },
        }
      }
      const original = this.registry.authorizations[processed.authorizationId] ?? previous
      return {
        status: 'authorized',
        authorization: original,
        executionId: executionIdFor(original),
        scopeRevision: original.scopeRevision,
        created: false,
      }
    }
    if (
      previous !== undefined &&
      previous.goalEpoch !== undefined &&
      event.goalEpoch !== undefined &&
      previous.goalEpoch !== event.goalEpoch
    ) {
      // A different linked goal is a new authorization, never a revision of the old goal.
      previous = undefined
    }
    if (previous !== undefined && this.registry.stopped[executionIdFor(previous)] !== undefined) {
      return { status: 'ignored', reason: 'the execution is stopped and cannot be reopened' }
    }
    const clarificationText =
      event.sourceKind === 'authenticated_clarification' && event.scope === undefined
    let clarificationPendingKey: string | undefined
    if (clarificationText) {
      if (IMPLEMENTATION_PROHIBITION.test(event.text ?? '')) {
        return {
          status: 'ignored',
          reason: 'the owner message explicitly prohibits implementation',
        }
      }
      clarificationPendingKey = matchingPendingKey(this.registry.pendingIntakes, event)
      if (clarificationPendingKey === undefined) {
        return {
          status: 'ignored',
          reason: 'the message is not an answer to a registered unresolved owner decision',
        }
      }
    }
    const pendingAfter = this.withoutPending(this.registry.pendingIntakes, clarificationPendingKey)
    const delegation = parseDelegationRestriction(event.text)
    const previousChild =
      (previous as ScopeAuthorizationRecord | undefined)?.childDelegation ?? 'allowed'
    let parallel: boolean
    let childDelegation: ChildDelegationPolicy
    if (previous === undefined) {
      parallel = event.parallel === false ? false : delegation.parallel
      childDelegation =
        event.parallel === false && delegation.parallel ? 'allowed' : delegation.childDelegation
    } else if (delegation.explicitRestriction) {
      parallel = event.parallel === true ? true : delegation.parallel
      childDelegation = delegation.childDelegation
    } else if (delegation.explicitRelaxation || event.parallel === true) {
      parallel = true
      childDelegation = delegation.explicitRelaxation ? 'allowed' : previousChild
    } else {
      parallel = event.parallel === false ? false : previous.parallel
      childDelegation = previousChild
    }
    if (event.parallel === false) parallel = false

    let scopeInput: ScopeInput
    if (event.scope !== undefined) {
      const normalized = normalizeScope(event.scope)
      if (!normalized.ok) {
        return this.recordUnresolvedIntake(
          event,
          key,
          'OWNER_DECISION_REQUIRED',
          normalized.message,
        )
      }
      scopeInput = normalized.scope
    } else {
      const parsed = await parseOwnerText(this.resolver, event.workspaceId, event.text ?? '')
      if (parsed.kind === 'ignored') {
        if (event.sourceKind === 'authenticated_clarification') {
          const clarified = await parseClarificationScope(
            this.resolver,
            event.workspaceId,
            event.text ?? '',
          )
          if (clarified === undefined) return { status: 'ignored', reason: parsed.reason }
          scopeInput = clarified
        } else {
          return { status: 'ignored', reason: parsed.reason }
        }
      } else if (parsed.kind === 'unresolved') {
        return this.recordUnresolvedIntake(event, key, 'OWNER_DECISION_REQUIRED', parsed.message)
      } else {
        scopeInput = parsed.scope
      }
      if (
        previous !== undefined &&
        scopeInput.kind === 'changes' &&
        previous.scopeKind !== 'task' &&
        !explicitBoundaryRevision(event.text ?? '')
      ) {
        const previousTaskUnits = new Set((previous as ScopeAuthorizationRecord).taskUnits ?? [])
        const previousUnits = previous.units.filter(
          (unit) => CHANGE_NAME.test(unit) && !previousTaskUnits.has(unit),
        )
        const merged = [...new Set([...scopeInput.changes, ...previousUnits])].sort()
        const sameUnits =
          previousUnits.length > 0 &&
          merged.length === previousUnits.length &&
          previousUnits.every((unit) => merged.includes(unit))
        if (sameUnits) {
          const previousChild = (previous as ScopeAuthorizationRecord).childDelegation ?? 'allowed'
          if (
            previous.parallel === parallel &&
            previousChild === childDelegation &&
            event.completion === undefined
          ) {
            await this.commit({
              ...this.registry,
              generation: this.registry.generation + 1,
              processedOwnerEvents: {
                ...processedEvents,
                [eventKey]: {
                  scopeRevision: previous.scopeRevision,
                  authorizationId: previous.authorizationId,
                },
              },
              ...(pendingAfter === undefined ? {} : { pendingIntakes: pendingAfter }),
            })
            return {
              status: 'authorized',
              authorization: previous,
              executionId: executionIdFor(previous),
              scopeRevision: previous.scopeRevision,
              created: false,
            }
          }
          scopeInput = { kind: 'changes', changes: merged }
        } else if (merged.length > scopeInput.changes.length) {
          scopeInput = { kind: 'changes', changes: merged }
        }
      }
    }
    const completion =
      event.completion ??
      (event.sourceKind === 'direct_owner_event' ||
      event.sourceKind === 'authenticated_clarification'
        ? ARCHIVE_REQUEST.test(event.text ?? '')
          ? ('archive' as const)
          : ('implement' as const)
        : undefined)
    if (completion !== 'implement' && completion !== 'archive' && completion !== 'integrate') {
      return this.recordUnresolvedIntake(
        event,
        key,
        'OWNER_DECISION_REQUIRED',
        'the completion boundary must be implement, archive, or integrate',
      )
    }
    const resolved = await resolveScopeInput(this.resolver, event.workspaceId, scopeInput)
    if (!resolved.ok) {
      return this.recordUnresolvedIntake(event, key, 'OWNER_DECISION_REQUIRED', resolved.message)
    }
    let inventory = resolved.inventory
    const boundaryRevision = explicitBoundaryRevision(event.text ?? '')
    if (
      previous !== undefined &&
      !boundaryRevision &&
      (scopeInput.kind === 'task' || previous.scopeKind === 'task') &&
      !(scopeInput.kind === 'changes' && previous.scopeKind !== 'task') &&
      !(scopeInput.kind === 'active_changes' && previous.scopeKind !== 'task')
    ) {
      const previousExecution = this.registry.executions[executionIdFor(previous)]
      const previousTaskIds = new Set<string>(
        (previous as ScopeAuthorizationRecord).taskUnits ??
          (previous.scopeKind === 'task' ? previous.units : []),
      )
      const previousUnits: readonly ExecutableUnit[] =
        previousExecution?.units ??
        previous.outcomes.map((outcome) => ({
          id: outcome.id,
          ...(previousTaskIds.has(outcome.id) ? {} : { change: outcome.id }),
          tasks: [],
          paths: previous.allowedPaths[outcome.id] ?? [],
        }))
      const previousIds = new Set(previousUnits.map((unit) => unit.id))
      const incomingTaskUnits = inventory.units.filter((unit) => unit.change === undefined)
      const incomingTaskIds = incomingTaskUnits.map((unit) => unit.id)
      const mergedTaskIds = new Set<string>([
        ...(previous.scopeKind === 'task' ? previous.units : []),
        ...previousTaskIds,
        ...incomingTaskIds,
      ])
      inventory = {
        scopeKind: scopeInput.kind === 'task' ? previous.scopeKind : inventory.scopeKind,
        outcomes: [
          ...previous.outcomes,
          ...inventory.outcomes.filter(
            (outcome) => !previous.outcomes.some((existing) => existing.id === outcome.id),
          ),
        ],
        units: [...previousUnits, ...inventory.units.filter((unit) => !previousIds.has(unit.id))],
        allowedPaths: { ...previous.allowedPaths, ...inventory.allowedPaths },
        planDigest:
          scopeInput.kind === 'task'
            ? (previous.planDigest ?? inventory.planDigest)
            : inventory.planDigest,
      }
      if (mergedTaskIds.size > 0) {
        ;(inventory as { taskUnits?: readonly string[] }).taskUnits = [...mergedTaskIds].sort()
      }
    }
    const nextDigest = outcomeDigestOf(inventory, completion, parallel, childDelegation)
    if (
      previous !== undefined &&
      authorizationDigestOf(previous) === nextDigest &&
      previous.planDigest === inventory.planDigest
    ) {
      await this.commit({
        ...this.registry,
        generation: this.registry.generation + 1,
        processedOwnerEvents: {
          ...processedEvents,
          [eventKey]: {
            scopeRevision: previous.scopeRevision,
            authorizationId: previous.authorizationId,
          },
        },
        ...(pendingAfter === undefined ? {} : { pendingIntakes: pendingAfter }),
      })
      return {
        status: 'authorized',
        authorization: previous,
        executionId: executionIdFor(previous),
        scopeRevision: previous.scopeRevision,
        created: false,
      }
    }
    const authorization = await this.makeAuthorization({
      event,
      sourceEventId: event.eventId,
      sourceKind: event.sourceKind,
      inventory,
      completion,
      parallel,
      childDelegation,
      ...(previous === undefined ? {} : { previous }),
    })
    const executionId = executionIdFor(authorization)
    const at = this.now()
    const existingSummary = this.registry.executions[executionId]
    const previousTriggers = this.registry.triggers[executionId] ?? []
    const sequence = (this.registry.eventSequence ?? 0) + 1
    const trigger: AssessmentTrigger = {
      triggerId: `${executionId}:${previous === undefined ? 'intake' : 'scope_revision'}:${String(sequence)}`,
      executionId,
      kind: previous === undefined ? 'intake' : 'scope_revision',
      observedAt: at,
      scopeRevision: authorization.scopeRevision,
    }
    const triggers = [...previousTriggers, trigger].slice(-MAX_COUNTED)
    const summary = buildExecutionSummary(
      authorization,
      inventory.units,
      this.config,
      at,
      triggers,
      existingSummary,
    )
    const laneEntries: Record<string, ExecutionLane> = {}
    for (const lane of summary.lanes) {
      laneEntries[`${executionId}\u0000${lane.id}`] = lane
    }
    const nextRegistry: ScopeRegistryState = {
      ...this.registry,
      generation: this.registry.generation + 1,
      eventSequence: sequence,
      executions: { ...this.registry.executions, [executionId]: summary },
      authorizations: {
        ...this.registry.authorizations,
        [authorization.authorizationId]: authorization,
      },
      lanes: { ...this.registry.lanes, ...laneEntries },
      triggers: { ...this.registry.triggers, [executionId]: triggers },
      processedOwnerEvents: {
        ...processedEvents,
        [eventKey]: {
          scopeRevision: authorization.scopeRevision,
          authorizationId: authorization.authorizationId,
        },
      },
      ...(pendingAfter === undefined ? {} : { pendingIntakes: pendingAfter }),
    }
    this.latestByRoot.set(key, authorization.authorizationId)
    await this.commit(nextRegistry)
    return {
      status: 'authorized',
      authorization,
      executionId,
      scopeRevision: authorization.scopeRevision,
      created: existingSummary === undefined,
    }
  }

  async begin(
    caller: ExecutionCaller,
    input: ExecutionBeginInput,
  ): Promise<ExecutionResponse<ExecutionBeginResult>> {
    if (this.disposed) {
      return executionFailure('INTERNAL_ERROR', 'the execution service is disposed', {
        retryable: true,
      })
    }
    if (!this.enabled) {
      return executionFailure(
        'CAPABILITY_UNAVAILABLE',
        'continuous execution is disabled by Host configuration',
      )
    }
    const key = rootKeyOf(caller)
    let authorization = this.authForRoot(key)
    if (caller.authorizationId !== undefined) {
      const pinned = this.registry.authorizations[caller.authorizationId]
      if (pinned === undefined || pinned.rootSessionId !== caller.sessionId) {
        return executionFailure(
          'SCOPE_NOT_AUTHORIZED',
          'the authorization does not belong to the calling owner session',
          { requiresOwner: true },
        )
      }
      authorization = pinned
      if (
        caller.authorizationRevision !== undefined &&
        caller.authorizationRevision !== pinned.scopeRevision
      ) {
        return executionFailure(
          'SCOPE_REVISION_STALE',
          `scope revision ${String(caller.authorizationRevision)} is not current; the accepted revision is ${String(pinned.scopeRevision)}`,
          {
            executionId: executionIdFor(pinned),
            requiresOwner: true,
            details: { currentScopeRevision: pinned.scopeRevision },
          },
        )
      }
    }
    if (authorization === undefined) {
      const normalized = normalizeScope(input.scope)
      if (!normalized.ok) {
        return executionFailure('OWNER_DECISION_REQUIRED', normalized.message, {
          requiresOwner: true,
        })
      }
      const foreign = Object.values(this.registry.authorizations).find(
        (entry) =>
          entry.rootSessionId !== caller.sessionId &&
          entry.workspaceId === caller.workspace &&
          entry.repositoryId === (caller.repositoryId ?? caller.workspace),
      )
      if (foreign !== undefined) {
        return executionFailure(
          'SCOPE_NOT_AUTHORIZED',
          'no owner authorization for the calling session covers this workspace; another session holds the accepted scope',
          { requiresOwner: true },
        )
      }
      return executionFailure(
        'OWNER_DECISION_REQUIRED',
        'no authenticated owner event authorizes this scope; model or classification input alone cannot establish authority',
        { requiresOwner: true },
      )
    }
    if (
      authorization.rootSessionId !== caller.sessionId ||
      authorization.workspaceId !== caller.workspace ||
      (caller.repositoryId !== undefined && authorization.repositoryId !== caller.repositoryId)
    ) {
      return executionFailure(
        'SCOPE_NOT_AUTHORIZED',
        'the accepted authorization belongs to another owner session or workspace',
        { requiresOwner: true },
      )
    }
    const executionId = executionIdFor(authorization)
    if (
      caller.authorizationRevision !== undefined &&
      caller.authorizationRevision !== authorization.scopeRevision
    ) {
      return executionFailure(
        'SCOPE_REVISION_STALE',
        `scope revision ${String(caller.authorizationRevision)} is not current; the accepted revision is ${String(authorization.scopeRevision)}`,
        {
          executionId,
          requiresOwner: true,
          details: { currentScopeRevision: authorization.scopeRevision },
        },
      )
    }
    const planCurrent = await this.revalidatePlan(authorization)
    if (!planCurrent.ok) {
      return executionFailure(
        'SCOPE_REVISION_STALE',
        'the accepted scope-defining plan changed or became unreadable; the owner must re-authorize the revised scope',
        { executionId, requiresOwner: true },
      )
    }
    if (
      input.completion !== 'implement' &&
      input.completion !== 'archive' &&
      input.completion !== 'integrate'
    ) {
      return executionFailure(
        'OWNER_DECISION_REQUIRED',
        'completion must be implement, archive, or integrate',
        {
          executionId,
          requiresOwner: true,
        },
      )
    }
    if (COMPLETION_RANK[input.completion] > COMPLETION_RANK[authorization.completion]) {
      return executionFailure(
        'SCOPE_NOT_AUTHORIZED',
        `completion boundary "${input.completion}" exceeds the authorized boundary "${authorization.completion}"`,
        {
          executionId,
          requiresOwner: true,
          details: {
            field: 'completion',
            authorized: authorization.completion,
            proposed: input.completion,
          },
        },
      )
    }
    if (COMPLETION_RANK[input.completion] < COMPLETION_RANK[authorization.completion]) {
      return executionFailure(
        'SCOPE_INCOMPLETE',
        `the proposal narrows the authorized completion boundary "${authorization.completion}"`,
        {
          executionId,
          requiresOwner: false,
          details: gapDetails([
            {
              id: 'completion',
              description: `completion boundary ${authorization.completion}`,
            },
          ]),
        },
      )
    }
    if (input.parallel === true && authorization.parallel === false) {
      return executionFailure(
        'SCOPE_NOT_AUTHORIZED',
        'the proposal relaxes the owner delegation restriction',
        {
          executionId,
          requiresOwner: true,
          details: { field: 'parallel', authorized: false, proposed: true },
        },
      )
    }
    let restricted: ScopeAuthorizationRecord | undefined
    if (input.parallel === false && authorization.parallel !== false) {
      restricted = {
        ...authorization,
        parallel: false,
        outcomeDigest: hashOf({
          scopeKind: authorization.scopeKind,
          outcomes: authorization.outcomes,
          units: authorization.units,
          allowedPaths: authorization.allowedPaths,
          planDigest: authorization.planDigest ?? '',
          completion: authorization.completion,
          parallel: false,
          childDelegation: (authorization as ScopeAuthorizationRecord).childDelegation ?? 'allowed',
        }),
        generation: authorization.generation + 1,
      }
    }
    const proposed = await normalizeScope(input.scope)
    if (!proposed.ok) {
      return executionFailure('SCOPE_NOT_AUTHORIZED', proposed.message, {
        executionId,
        requiresOwner: true,
      })
    }
    const proposalScope = proposed.scope
    const authorizedChanges = authorization.units.filter((change) => CHANGE_NAME.test(change))
    if (proposalScope.kind === 'changes') {
      if (authorization.scopeKind === 'task') {
        return executionFailure(
          'SCOPE_NOT_AUTHORIZED',
          'the proposal adds targets outside the authorized standalone task',
          {
            executionId,
            requiresOwner: true,
            details: { addedTargets: proposalScope.changes.slice(0, MAX_GAPS) },
          },
        )
      }
      const added = proposalScope.changes.filter((change) => !authorizedChanges.includes(change))
      if (added.length > 0) {
        return executionFailure(
          'SCOPE_NOT_AUTHORIZED',
          'the proposal adds targets outside the authorized owner scope',
          {
            executionId,
            requiresOwner: true,
            details: { addedTargets: added.slice(0, MAX_GAPS) },
          },
        )
      }
      const missing = authorization.outcomes.filter(
        (outcome) => !proposalScope.changes.includes(outcome.id),
      )
      if (missing.length > 0) {
        return executionFailure(
          'SCOPE_INCOMPLETE',
          'the proposal omits obligations from the complete authorized outcome',
          {
            executionId,
            requiresOwner: false,
            details: gapDetails(
              missing.map((outcome) => ({ id: outcome.id, description: outcome.description })),
            ),
          },
        )
      }
    } else if (proposalScope.kind === 'active_changes') {
      if (authorization.scopeKind !== 'active_changes') {
        if (authorization.scopeKind === 'task') {
          return executionFailure(
            'SCOPE_NOT_AUTHORIZED',
            'the proposal selects active changes outside the authorized standalone task',
            { executionId, requiresOwner: true },
          )
        }
        const active = (await this.resolver.activeChanges(caller.workspace)).filter((change) =>
          CHANGE_NAME.test(change),
        )
        const added = active.filter((change) => !authorizedChanges.includes(change))
        if (added.length > 0) {
          return executionFailure(
            'SCOPE_NOT_AUTHORIZED',
            'the proposal selects active changes outside the authorized owner scope',
            {
              executionId,
              requiresOwner: true,
              details: { addedTargets: added.slice(0, MAX_GAPS) },
            },
          )
        }
        const missing = authorization.outcomes.filter((outcome) => !active.includes(outcome.id))
        if (missing.length > 0) {
          return executionFailure(
            'SCOPE_INCOMPLETE',
            'the proposal omits obligations from the complete authorized outcome',
            {
              executionId,
              requiresOwner: false,
              details: gapDetails(
                missing.map((outcome) => ({ id: outcome.id, description: outcome.description })),
              ),
            },
          )
        }
      }
    } else {
      if (authorization.scopeKind !== 'task' || authorization.outcomes.length !== 1) {
        return executionFailure(
          'SCOPE_NOT_AUTHORIZED',
          'the proposal adds a standalone task outside the authorized owner scope',
          { executionId, requiresOwner: true },
        )
      }
      const authorizedOutcome = authorization.outcomes[0] as AuthorizedOutcome
      if (proposalScope.description !== authorizedOutcome.description) {
        return executionFailure(
          'SCOPE_NOT_AUTHORIZED',
          'the proposal changes the authorized standalone outcome',
          {
            executionId,
            requiresOwner: true,
            details: { field: 'scope.description' },
          },
        )
      }
      const allowed = authorization.allowedPaths[authorization.units[0] ?? ''] ?? []
      const added = proposalScope.paths.filter(
        (path) => !allowed.some((entry) => pathWithin(path, entry)),
      )
      if (added.length > 0) {
        return executionFailure(
          'SCOPE_NOT_AUTHORIZED',
          'the proposal adds write paths outside the authorized standalone scope',
          {
            executionId,
            requiresOwner: true,
            details: { addedPaths: added.slice(0, MAX_GAPS) },
          },
        )
      }
      const missing = allowed.filter(
        (path) => !proposalScope.paths.some((entry) => pathCovers(entry, path)),
      )
      if (missing.length > 0) {
        return executionFailure(
          'SCOPE_INCOMPLETE',
          'the proposal omits authorized write paths from the complete outcome',
          {
            executionId,
            requiresOwner: false,
            details: gapDetails(
              missing.map((path) => ({ id: `path:${path}`, description: `write path ${path}` })),
            ),
          },
        )
      }
    }
    const existing = this.registry.executions[executionId]
    if (this.registry.stopped[executionId] !== undefined || existing?.state === 'stopped') {
      return executionFailure('EXECUTION_STOPPED', 'the execution is stopped and admits no work', {
        executionId,
      })
    }
    if (restricted !== undefined) {
      const restrictedExecutionId = executionIdFor(authorization)
      const restrictedSummary = this.registry.executions[restrictedExecutionId]
      await this.commit({
        ...this.registry,
        generation: this.registry.generation + 1,
        authorizations: {
          ...this.registry.authorizations,
          [authorization.authorizationId]: restricted,
        },
        ...(restrictedSummary === undefined
          ? {}
          : {
              executions: {
                ...this.registry.executions,
                [restrictedExecutionId]: {
                  ...restrictedSummary,
                  parallel: false,
                  generation: restricted.generation,
                },
              },
            }),
      })
      authorization = restricted
    }
    let summary: ExecutionSummary
    let nextRegistry = this.registry
    if (existing === undefined) {
      const at = this.now()
      const sequence = (this.registry.eventSequence ?? 0) + 1
      const trigger: AssessmentTrigger = {
        triggerId: `${executionId}:intake:${String(sequence)}`,
        executionId,
        kind: 'intake',
        observedAt: at,
        scopeRevision: authorization.scopeRevision,
      }
      const triggers = [trigger]
      summary = buildExecutionSummary(
        authorization,
        authorization.units.map((unitId) => ({
          id: unitId,
          ...(authorization.scopeKind === 'task' ? {} : { change: unitId }),
          tasks: [],
          paths: authorization.allowedPaths[unitId] ?? [],
        })),
        this.config,
        at,
        triggers,
      )
      const laneEntries: Record<string, ExecutionLane> = {}
      for (const lane of summary.lanes) {
        laneEntries[`${executionId}\u0000${lane.id}`] = lane
      }
      nextRegistry = {
        ...this.registry,
        generation: this.registry.generation + 1,
        eventSequence: sequence,
        executions: { ...this.registry.executions, [executionId]: summary },
        lanes: { ...this.registry.lanes, ...laneEntries },
        triggers: { ...this.registry.triggers, [executionId]: triggers },
      }
      await this.commit(nextRegistry)
    } else {
      summary = existing
    }
    if (!this.admittedBegins.has(executionId)) {
      this.admittedBegins.add(executionId)
      await this.hooks.admit?.(summary, authorization)
    }
    return {
      ok: true,
      executionId,
      authorizationId: authorization.authorizationId,
      scopeRevision: authorization.scopeRevision,
      state: summary.state,
      scope: effectiveScope(authorization),
      completion: authorization.completion,
      parallel: authorization.parallel,
      writingLimit: summary.writingLimit,
      maxWriteLanes: summary.maxWriteLanes,
      assessmentIntervalSeconds: summary.assessmentIntervalSeconds,
      outcomes: authorization.outcomes.slice(0, MAX_COUNTED),
      units: summary.units.slice(0, MAX_COUNTED),
      lanes: summary.lanes.slice(0, MAX_COUNTED),
    }
  }

  async status(
    caller: ExecutionCaller,
    input: ExecutionStatusInput,
  ): Promise<ExecutionResponse<ExecutionStatusResult>> {
    const executionId = typeof input.executionId === 'string' ? input.executionId.trim() : ''
    const summary = executionId === '' ? undefined : this.registry.executions[executionId]
    if (summary === undefined) {
      return executionFailure('EXECUTION_NOT_FOUND', 'the execution was not found', {})
    }
    if (
      summary.rootSessionId !== caller.sessionId ||
      summary.workspaceId !== caller.workspace ||
      (caller.repositoryId !== undefined && summary.repositoryId !== caller.repositoryId)
    ) {
      return executionFailure(
        'SCOPE_NOT_AUTHORIZED',
        'the execution belongs to another authorized owner or workspace',
        { requiresOwner: true },
      )
    }
    const lanes = summary.lanes
    const activeLaneStates = new Set([
      'reserved',
      'preparing',
      'starting',
      'running',
      'blocked',
      'awaiting_review',
      'needs_correction',
      'awaiting_integration',
      'recovering',
    ])
    const activeWriters = lanes.filter(
      (lane) =>
        lane.mode === 'write' &&
        (lane.state === 'running' ||
          lane.state === 'awaiting_review' ||
          lane.state === 'needs_correction'),
    ).length
    const reservedWriters = lanes.filter(
      (lane) =>
        lane.mode === 'write' &&
        (lane.state === 'reserved' ||
          lane.state === 'preparing' ||
          lane.state === 'starting' ||
          lane.state === 'recovering'),
    ).length
    const capacity: ExecutionCapacity = {
      writingLimit: summary.writingLimit,
      maxWriteLanes: summary.maxWriteLanes,
      activeWriters,
      reservedWriters,
      availableWriters: Math.max(0, summary.writingLimit - activeWriters - reservedWriters),
    }
    const unitState = summary.units.map((unit) => {
      const unitLanes = lanes.filter((lane) => lane.unitId === unit.id)
      const completed =
        unitLanes.length > 0 && unitLanes.every((lane) => lane.state === 'completed')
      const active = unitLanes.some((lane) => activeLaneStates.has(lane.state))
      return { unit, completed, active }
    })
    const completedUnits = unitState.filter((entry) => entry.completed).length
    const activeUnits = unitState.filter((entry) => entry.active).length
    const totalUnits = summary.units.length
    const coverage: ExecutionCoverage = {
      total: totalUnits,
      completed: completedUnits,
      active: activeUnits,
      planned: Math.max(0, totalUnits - completedUnits - activeUnits),
      remaining: Math.max(0, totalUnits - completedUnits),
    }
    const assignments = Object.values(this.registry.assignments)
      .filter((attempt) => attempt.executionId === executionId)
      .slice(0, MAX_COUNTED)
      .map((attempt) => ({
        ...attempt,
        ...(attempt.failure === undefined ? {} : { failure: bounded(attempt.failure, 200) }),
      }))
    const blockers = (this.registry.bottlenecks[executionId] ?? [])
      .slice(0, MAX_GAPS)
      .map((blocker) => ({
        ...blocker,
        cause: bounded(blocker.cause, 200),
        expectedReleaseCondition: bounded(blocker.expectedReleaseCondition, 200),
        ...(blocker.observedOutcome === undefined
          ? {}
          : { observedOutcome: bounded(blocker.observedOutcome, 200) }),
        attemptedRemedies: blocker.attemptedRemedies
          .slice(0, MAX_GAPS)
          .map((remedy) => bounded(remedy, 160)),
      }))
    const remedies = [...new Set(blockers.flatMap((blocker) => blocker.attemptedRemedies))].slice(
      0,
      MAX_COUNTED,
    )
    const idleReasons: string[] = []
    if (summary.state === 'stopped') idleReasons.push('the execution is stopped')
    else if (summary.state === 'failed') idleReasons.push('the execution failed')
    else if (summary.state === 'planning')
      idleReasons.push('no verified assignment has been admitted yet')
    else if (summary.state === 'blocked') idleReasons.push('the execution is blocked')
    else if (capacity.availableWriters === 0) idleReasons.push('writing capacity is fully occupied')
    const decisionNeeds: string[] = []
    const pending = this.registry.pendingIntakes?.[rootKeyOf(caller)]
    if (pending !== undefined) decisionNeeds.push(bounded(pending.message, 200))
    return {
      ok: true,
      executionId: summary.executionId,
      authorizationId: summary.authorizationId,
      rootSessionId: summary.rootSessionId,
      workspaceId: summary.workspaceId,
      repositoryId: summary.repositoryId,
      scopeRevision: summary.scopeRevision,
      state: summary.state,
      completion: summary.completion,
      parallel: summary.parallel,
      writingLimit: summary.writingLimit,
      maxWriteLanes: summary.maxWriteLanes,
      assessmentIntervalSeconds: summary.assessmentIntervalSeconds,
      outcomes: summary.outcomes.slice(0, MAX_COUNTED),
      units: summary.units.slice(0, MAX_COUNTED),
      lanes: lanes.slice(0, MAX_COUNTED),
      assessmentsDue: summary.assessmentsDue.slice(0, MAX_COUNTED),
      ...(summary.lastAssessmentAt === undefined
        ? {}
        : { lastAssessmentAt: summary.lastAssessmentAt }),
      ...(summary.nextAssessmentAt === undefined
        ? {}
        : { nextAssessmentAt: summary.nextAssessmentAt }),
      bottleneckIds: summary.bottleneckIds.slice(0, MAX_COUNTED),
      generation: summary.generation,
      cancellationGeneration: summary.cancellationGeneration,
      coverage,
      capacity,
      unitCounts: {
        total: totalUnits,
        completed: completedUnits,
        active: activeUnits,
        remaining: Math.max(0, totalUnits - completedUnits),
      },
      assignments,
      blockers,
      remedies,
      idleReasons,
      decisionNeeds,
    }
  }

  async stop(
    caller: ExecutionCaller,
    input: ExecutionStopInput,
  ): Promise<ExecutionResponse<ExecutionStopResult>> {
    const executionId = typeof input.executionId === 'string' ? input.executionId.trim() : ''
    const summary = executionId === '' ? undefined : this.registry.executions[executionId]
    if (summary === undefined) {
      return executionFailure('EXECUTION_NOT_FOUND', 'the execution was not found', {})
    }
    if (
      summary.rootSessionId !== caller.sessionId ||
      summary.workspaceId !== caller.workspace ||
      (caller.repositoryId !== undefined && summary.repositoryId !== caller.repositoryId)
    ) {
      return executionFailure(
        'SCOPE_NOT_AUTHORIZED',
        'only the authorized owner may stop this execution',
        { requiresOwner: true },
      )
    }
    const at = this.now()
    const transition = applyDurableStop(this.registry, executionId, at)
    if (!transition.ok) {
      return executionFailure('EXECUTION_NOT_FOUND', transition.message, {})
    }
    const result: ExecutionStopResult = {
      executionId,
      state: 'stopped',
      admissionEnabled: false,
      cancellationRequested: true,
      preservedWorktrees: transition.preservedWorktrees,
    }
    if (!transition.repeated) {
      await this.commit(transition.state)
      await this.hooks.onStop?.(result)
    }
    return { ok: true, ...result }
  }

  async recordMilestone(
    executionId: string,
    kind: AssessmentTriggerKind,
    observedAt?: number,
    attemptKey?: string,
  ): Promise<ExecutionResponse<ExecutionSummary>> {
    const summary = this.registry.executions[executionId]
    if (summary === undefined) {
      return executionFailure('EXECUTION_NOT_FOUND', 'the execution was not found', {})
    }
    if (this.registry.stopped[executionId] !== undefined || summary.state === 'stopped') {
      return executionFailure(
        'EXECUTION_STOPPED',
        'the execution is stopped and admits no assessment',
        {
          executionId,
        },
      )
    }
    if (summary.state === 'completed' || summary.state === 'failed') {
      return executionFailure(
        'EXECUTION_STOPPED',
        'the execution is terminal and admits no assessment',
        { executionId },
      )
    }
    const at = observedAt ?? this.now()
    const attemptTriggerId =
      attemptKey === undefined || attemptKey.trim() === ''
        ? undefined
        : `${executionId}:${kind}:${bounded(attemptKey, 120)}`
    if (attemptTriggerId !== undefined) {
      const previous = [...(this.registry.triggers[executionId] ?? summary.assessmentsDue)].find(
        (trigger) => trigger.triggerId === attemptTriggerId,
      )
      if (previous !== undefined) return { ok: true, ...summary }
    }
    const sequence = (this.registry.eventSequence ?? 0) + 1
    const trigger: AssessmentTrigger = {
      triggerId: attemptTriggerId ?? `${executionId}:${kind}:${String(sequence)}`,
      executionId,
      kind,
      observedAt: at,
      scopeRevision: summary.scopeRevision,
    }
    const triggers = [...summary.assessmentsDue, trigger].slice(-MAX_COUNTED)
    const nextSummary: ExecutionSummary = {
      ...summary,
      assessmentsDue: triggers,
      nextAssessmentAt: at + summary.assessmentIntervalSeconds * 1000,
    }
    await this.commit({
      ...this.registry,
      generation: this.registry.generation + 1,
      eventSequence: sequence,
      executions: { ...this.registry.executions, [executionId]: nextSummary },
      triggers: { ...this.registry.triggers, [executionId]: triggers },
    })
    return { ok: true, ...nextSummary }
  }

  dispose(): void {
    this.disposed = true
  }

  /** Current authenticated execution state, for Host projection and adapters. */
  snapshotState(): ScopeRegistryState {
    return this.registry
  }

  /** Restore a verified persisted state before any operation is admitted. */
  restoreState(state: ExecutionRegistryState): void {
    this.registry = state as ScopeRegistryState
    this.latestByRoot.clear()
    for (const authorization of Object.values(state.authorizations)) {
      if (authorization.rootSessionId === undefined) continue
      this.latestByRoot.set(rootKeyOf(authorization), authorization.authorizationId)
    }
  }
}

export function createInMemoryExecutionService(
  options: ExecutionServiceOptions,
): InMemoryExecutionService {
  return new InMemoryExecutionService(options)
}
