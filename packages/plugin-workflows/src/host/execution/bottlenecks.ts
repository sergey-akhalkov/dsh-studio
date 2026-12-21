import { createHash } from 'node:crypto'
import type {
  AuthorizationRecord,
  BottleneckRecord,
  SessionReviewAction,
  SessionReviewActionKind,
  SessionReviewBottleneck,
  SessionReviewDelivery,
  SessionReviewFinding,
  SessionReviewRemedyOutcome,
} from './contracts.js'

/**
 * Outcome-based bottleneck assessment (D11). The scheduler calls
 * `assessBottlenecks` for every mandatory milestone with the current findings
 * and remedy outcomes. The function is stateless: cause identity and age come
 * from the previous records, and an auxiliary investigation is deduplicated
 * only inside the assessment that requested it.
 */

export type BottleneckKind =
  | 'under_decomposition'
  | 'unnecessary_dependency'
  | 'idle_capacity'
  | 'stalled_assignment'
  | 'shared_resource_contention'
  | 'missing_lead_participation'
  | 'delayed_review'
  | 'integration_congestion'
  | 'capacity_saturation'
  | 'owner_decision'
  | 'other'

export type BottleneckStatus = 'open' | 'productive' | 'stalled' | 'owner_decision'

export interface BottleneckProgress {
  readonly at: number
  /** Verified progress evidence, e.g. committed work, ticks, progress note or report. */
  readonly evidence: string
}

export interface BottleneckFinding {
  /** Stable cause identity within the execution; repeated findings keep its age. */
  readonly cause: string
  readonly kind?: BottleneckKind
  readonly affectedLanes: readonly string[]
  readonly owner: string
  readonly expectedReleaseCondition: string
  /** The expected release condition has been observed; the cause closes. */
  readonly releaseObserved?: boolean
  /** Newly confirmed progress. Elapsed time or unchanged headings are not progress. */
  readonly progress?: BottleneckProgress
  /** Explicit verified stall evidence; time alone never establishes a stall. */
  readonly stalled?: boolean
  /** Remedy the Host is about to initiate for this cause. */
  readonly proposedRemedy?: string
  readonly nextReviewAt?: number
  /** Owner decision waits stay open without an automatic remedy route. */
  readonly requiresOwnerDecision?: boolean
}

export interface BottleneckRemedyOutcome {
  readonly bottleneckId: string
  readonly remedy: string
  readonly outcome: 'effective' | 'ineffective' | 'pending'
  readonly observedAt: number
  readonly evidence?: string
}

export interface BottleneckInvestigation {
  /** Deduplication key, bounded to one assessment. */
  readonly key: string
  readonly kind?: string
  readonly target?: string
}

export interface BottleneckAssessmentInput {
  readonly assessmentId: string
  readonly executionId: string
  readonly now: number
  /** Default next reconsideration delay. */
  readonly reviewIntervalMs?: number
  readonly findings: readonly BottleneckFinding[]
  readonly previous?: readonly BottleneckRecord[]
  readonly remedyOutcomes?: readonly BottleneckRemedyOutcome[]
  readonly investigations?: readonly BottleneckInvestigation[]
  /** Upper bound on auxiliary investigations per assessment. */
  readonly maxInvestigations?: number
}

/** A bottleneck record plus its derived assessment state. */
export interface AssessedBottleneck extends BottleneckRecord {
  readonly kind: BottleneckKind
  readonly status: BottleneckStatus
  readonly ageMs: number
  readonly progressConfirmed: boolean
  readonly stalled: boolean
  readonly ownerDecision: boolean
  readonly routeChangeRequired: boolean
  readonly remedyOutcomes: readonly BottleneckRemedyOutcome[]
}

export interface BottleneckRouteChange {
  readonly bottleneckId: string
  readonly cause: string
  readonly previousRemedy: string
  readonly requirement: 'alternative_route_or_constraint'
}

export interface BottleneckAssessmentResult {
  readonly assessmentId: string
  readonly executionId: string
  readonly bottlenecks: readonly AssessedBottleneck[]
  readonly released: readonly BottleneckRecord[]
  readonly resolved: readonly BottleneckRecord[]
  readonly investigations: readonly BottleneckInvestigation[]
  readonly suppressedInvestigations: number
  readonly routeChanges: readonly BottleneckRouteChange[]
}

const DEFAULT_REVIEW_INTERVAL_MS = 60_000
const DEFAULT_MAX_INVESTIGATIONS = 8

/** Stable bottleneck identity from the execution and its cause identity. */
export function bottleneckIdFor(executionId: string, cause: string): string {
  const digest = createHash('sha256')
    .update(`${executionId}\u0000${cause}`)
    .digest('hex')
    .slice(0, 16)
  return `bn-${digest}`
}

function kindOf(finding: BottleneckFinding): BottleneckKind {
  return finding.kind ?? 'other'
}

function normalizeRemedies(
  existing: readonly string[],
  proposed: string | undefined,
): { readonly remedies: string[]; readonly added: boolean } {
  const remedies = [...existing]
  if (proposed !== undefined && proposed.trim() !== '' && !remedies.includes(proposed)) {
    remedies.push(proposed)
    return { remedies, added: true }
  }
  return { remedies, added: false }
}

/**
 * Assess every unfinished unit's bottlenecks for one mandatory assessment.
 * A released cause closes; an ineffective remedy keeps original age and asks
 * for another route; progress keeps a long operation productive.
 */
export function assessBottlenecks(input: BottleneckAssessmentInput): BottleneckAssessmentResult {
  const interval = Math.max(0, input.reviewIntervalMs ?? DEFAULT_REVIEW_INTERVAL_MS)
  const previous = new Map<string, BottleneckRecord>()
  for (const record of input.previous ?? []) {
    if (record.executionId === input.executionId) previous.set(record.id, record)
  }
  const previousByCause = new Map<string, BottleneckRecord>()
  for (const record of previous.values()) previousByCause.set(record.cause, record)

  const outcomesByBottleneck = new Map<string, BottleneckRemedyOutcome[]>()
  for (const outcome of input.remedyOutcomes ?? []) {
    if (!Number.isFinite(outcome.observedAt)) continue
    const list = outcomesByBottleneck.get(outcome.bottleneckId) ?? []
    list.push(outcome)
    outcomesByBottleneck.set(outcome.bottleneckId, list)
  }

  const bottlenecks: AssessedBottleneck[] = []
  const released: BottleneckRecord[] = []
  const resolved: BottleneckRecord[] = []
  const routeChanges: BottleneckRouteChange[] = []
  const seenCauses = new Set<string>()

  for (const finding of input.findings) {
    const cause = finding.cause.trim()
    if (cause === '') continue
    if (seenCauses.has(cause)) continue
    seenCauses.add(cause)
    const prior = previousByCause.get(cause)
    const id = prior?.id ?? bottleneckIdFor(input.executionId, cause)
    const kind = kindOf(finding)
    const ownerDecision = kind === 'owner_decision' || finding.requiresOwnerDecision === true
    const firstObservedAt = prior?.firstObservedAt ?? input.now
    const findingProgress =
      finding.progress !== undefined &&
      Number.isFinite(finding.progress.at) &&
      finding.progress.at > (prior?.lastProgressAt ?? Number.NEGATIVE_INFINITY)
    const lastProgressAt = findingProgress ? finding.progress?.at : prior?.lastProgressAt
    const progressConfirmed = findingProgress
    const newOutcomes = outcomesByBottleneck.get(id) ?? []
    const ineffective = newOutcomes.filter((outcome) => outcome.outcome === 'ineffective')
    const effective = newOutcomes.filter((outcome) => outcome.outcome === 'effective')
    const { remedies } = normalizeRemedies(prior?.attemptedRemedies ?? [], finding.proposedRemedy)
    // Keep every previously recorded attempt, including ones no longer proposed.
    const attemptedRemedies = [...remedies]
    for (const outcome of newOutcomes) {
      if (outcome.remedy.trim() !== '' && !attemptedRemedies.includes(outcome.remedy)) {
        attemptedRemedies.push(outcome.remedy)
      }
    }
    const observedOutcome =
      finding.releaseObserved === true
        ? 'release condition observed'
        : newOutcomes.length > 0
          ? newOutcomes
              .slice()
              .sort((left, right) => left.observedAt - right.observedAt)
              .map((outcome) =>
                outcome.evidence === undefined
                  ? `${outcome.remedy}: ${outcome.outcome}`
                  : `${outcome.remedy}: ${outcome.outcome} (${outcome.evidence})`,
              )
              .join('; ')
          : prior?.observedOutcome
    const record: BottleneckRecord = {
      id,
      cause,
      executionId: input.executionId,
      affectedLanes: [...new Set(finding.affectedLanes)],
      firstObservedAt,
      ...(lastProgressAt === undefined || !Number.isFinite(lastProgressAt)
        ? {}
        : { lastProgressAt }),
      owner: finding.owner,
      attemptedRemedies,
      expectedReleaseCondition: finding.expectedReleaseCondition,
      ...(observedOutcome === undefined ? {} : { observedOutcome }),
      nextReviewAt: finding.nextReviewAt ?? input.now + interval,
    }
    if (finding.releaseObserved === true) {
      released.push(record)
      continue
    }
    const stalled =
      !ownerDecision &&
      !progressConfirmed &&
      (finding.stalled === true || kind === 'stalled_assignment')
    const status: BottleneckStatus = ownerDecision
      ? 'owner_decision'
      : progressConfirmed
        ? 'productive'
        : stalled
          ? 'stalled'
          : 'open'
    const latestOutcome = newOutcomes
      .slice()
      .sort((left, right) => left.observedAt - right.observedAt)
      .at(-1)
    const routeChangeRequired =
      !ownerDecision &&
      ineffective.length > 0 &&
      (latestOutcome === undefined || latestOutcome.outcome !== 'effective') &&
      effective.length === 0
    if (routeChangeRequired) {
      const failed = ineffective[ineffective.length - 1] as BottleneckRemedyOutcome
      routeChanges.push({
        bottleneckId: id,
        cause,
        previousRemedy: failed.remedy,
        requirement: 'alternative_route_or_constraint',
      })
    }
    bottlenecks.push({
      ...record,
      kind,
      status,
      ageMs: Math.max(0, input.now - firstObservedAt),
      progressConfirmed,
      stalled,
      ownerDecision,
      routeChangeRequired,
      remedyOutcomes: newOutcomes,
    })
  }

  // An unclosed cause stays open until its release condition is confirmed;
  // absence from one assessment's findings is not evidence of release.
  for (const prior of previous.values()) {
    if (seenCauses.has(prior.cause)) continue
    const priorAssessed = prior as Partial<AssessedBottleneck>
    const kind: BottleneckKind = priorAssessed.kind ?? 'other'
    const ownerDecision = kind === 'owner_decision' || priorAssessed.ownerDecision === true
    const outcomes = outcomesByBottleneck.get(prior.id) ?? []
    const ineffective = outcomes.filter((outcome) => outcome.outcome === 'ineffective')
    const effective = outcomes.filter((outcome) => outcome.outcome === 'effective')
    const attemptedRemedies = [...prior.attemptedRemedies]
    for (const outcome of outcomes) {
      if (outcome.remedy.trim() !== '' && !attemptedRemedies.includes(outcome.remedy)) {
        attemptedRemedies.push(outcome.remedy)
      }
    }
    const observedOutcome =
      outcomes.length > 0
        ? outcomes
            .slice()
            .sort((left, right) => left.observedAt - right.observedAt)
            .map((outcome) =>
              outcome.evidence === undefined
                ? `${outcome.remedy}: ${outcome.outcome}`
                : `${outcome.remedy}: ${outcome.outcome} (${outcome.evidence})`,
            )
            .join('; ')
        : prior.observedOutcome
    const stalled =
      !ownerDecision &&
      (priorAssessed.stalled === true ||
        priorAssessed.status === 'stalled' ||
        kind === 'stalled_assignment')
    const status: BottleneckStatus = ownerDecision ? 'owner_decision' : stalled ? 'stalled' : 'open'
    const routeChangeRequired = !ownerDecision && ineffective.length > 0 && effective.length === 0
    bottlenecks.push({
      ...prior,
      attemptedRemedies,
      ...(observedOutcome === undefined ? {} : { observedOutcome }),
      nextReviewAt: input.now + interval,
      kind,
      status,
      ageMs: Math.max(0, input.now - prior.firstObservedAt),
      progressConfirmed: false,
      stalled,
      ownerDecision,
      routeChangeRequired,
      remedyOutcomes: outcomes,
    })
  }

  const seenInvestigations = new Set<string>()
  const investigations: BottleneckInvestigation[] = []
  let suppressedInvestigations = 0
  const limit = Math.max(0, input.maxInvestigations ?? DEFAULT_MAX_INVESTIGATIONS)
  for (const investigation of input.investigations ?? []) {
    if (investigation.key === '' || seenInvestigations.has(investigation.key)) {
      suppressedInvestigations += 1
      continue
    }
    seenInvestigations.add(investigation.key)
    if (investigations.length >= limit) {
      suppressedInvestigations += 1
      continue
    }
    investigations.push(investigation)
  }

  return {
    assessmentId: input.assessmentId,
    executionId: input.executionId,
    bottlenecks,
    released,
    resolved,
    investigations,
    suppressedInvestigations,
    routeChanges,
  }
}

/**
 * Corrective action planning for Session Execution Review (D7). Planning is
 * pure: it classifies validated findings against existing authority and never
 * executes, steers or persists by itself.
 */

export interface SessionReviewActionProposal {
  readonly id?: string
  readonly kind: SessionReviewActionKind
  readonly description: string
  readonly owner?: string
  readonly obligationId?: string
  readonly bottleneckId?: string
  readonly laneId?: string
  readonly expectedEffect?: string
  readonly verificationCriterion?: string
  /** Optional link to the finding that motivated this proposal. */
  readonly findingId?: string
  readonly requiresOwnerDecision?: boolean
}

export interface SessionReviewActionAuthority {
  /** Authenticated managed execution authorization; omitted for observation-only sessions. */
  readonly authorization?: AuthorizationRecord
  /** Lanes already planned as ready and independent inside the authorization. */
  readonly readyLaneIds?: readonly string[]
  /** Concrete scheduler reason a proposed lane is unavailable, when known. */
  readonly unavailableLaneReasons?: Readonly<Record<string, string>>
  /** Compatible free capacity for mechanical admission; omitted means none. */
  readonly availableCapacity?: number
  /** True when the finding is raised by a subagent and must roll up to its lead. */
  readonly subagent?: boolean
  /** Owner receiving subagent roll-up; defaults to "lead". */
  readonly leadOwner?: string
}

export interface SessionReviewActionInput {
  readonly reviewId: string
  readonly createdAt: number
  readonly findings: readonly SessionReviewFinding[]
  readonly proposals?: readonly SessionReviewActionProposal[]
  readonly ownerDecisionObligationIds?: readonly string[]
  readonly authority?: SessionReviewActionAuthority
}

export interface SessionReviewFindingDisposition {
  readonly findingId: string
  readonly owner: string
  readonly actionIds: readonly string[]
  readonly delivery: SessionReviewDelivery
  readonly status: SessionReviewAction['status']
  readonly blockedReason?: string
}

export interface SessionReviewActionPlan {
  /** Every persisted action record, including explicit no_action classifications. */
  readonly actions: readonly SessionReviewAction[]
  /** Authorized direct mechanical actions to execute now. */
  readonly executable: readonly SessionReviewAction[]
  /** Actions delivered as one bounded non-owner Host steer. */
  readonly steers: readonly SessionReviewAction[]
  /** Owner decisions routed through clarification. */
  readonly ownerClarifications: readonly SessionReviewAction[]
  /** Actions refused or blocked with a concrete reason. */
  readonly refused: readonly SessionReviewAction[]
  /** One entry per input finding: every finding has an owner, an action, or a blocked reason. */
  readonly findings: readonly SessionReviewFindingDisposition[]
}

function trimmed(value: string | undefined): string | undefined {
  const result = value?.trim()
  return result === undefined || result === '' ? undefined : result
}

function firstOwner(...candidates: Array<string | undefined>): string {
  for (const candidate of candidates) {
    const owner = trimmed(candidate)
    if (owner !== undefined) return owner
  }
  return 'lead'
}

function sessionReviewActionId(reviewId: string, key: string): string {
  return `sra-${createHash('sha256').update(`${reviewId}\u0000${key}`).digest('hex').slice(0, 16)}`
}

interface PlannedProposal {
  readonly proposal: SessionReviewActionProposal
  readonly finding: SessionReviewFinding | undefined
  readonly findingIndex: number | undefined
}

/**
 * Turn validated findings and proposed actions into classified, bounded
 * SessionReviewAction records. Authorized independent lane dispatch executes
 * directly; out-of-authority actions are refused; owner decisions become
 * clarification; no-action findings produce a record with no execution or steer.
 */
export function planSessionReviewActions(input: SessionReviewActionInput): SessionReviewActionPlan {
  const authority = input.authority
  const authorization = authority?.authorization
  const remaining = { capacity: Math.max(0, Math.floor(authority?.availableCapacity ?? 0)) }
  const dispatchedLanes = new Set<string>()
  const actions: SessionReviewAction[] = []
  const actionById = new Map<string, SessionReviewAction>()
  const linkedActionIds = new Map<number, string[]>()
  const linkedProposalKeys = new Set<number>()

  const findings = input.findings.map((finding, index) => ({ finding, index }))
  const findingIndexFor = (
    proposal: SessionReviewActionProposal,
  ): { readonly finding: SessionReviewFinding; readonly index: number } | undefined => {
    const findingId = trimmed(proposal.findingId)
    if (findingId !== undefined) {
      const byId = findings.find(({ finding }) => trimmed(finding.id) === findingId)
      if (byId !== undefined) return byId
    }
    const obligationId = trimmed(proposal.obligationId)
    if (obligationId !== undefined) {
      const byObligation = findings.find(
        ({ finding }) => trimmed(finding.obligationId) === obligationId,
      )
      if (byObligation !== undefined) return byObligation
    }
    const bottleneckId = trimmed(proposal.bottleneckId)
    if (bottleneckId !== undefined) {
      const byBottleneck = findings.find(
        ({ finding }) =>
          trimmed(finding.bottleneckId) === bottleneckId || trimmed(finding.id) === bottleneckId,
      )
      if (byBottleneck !== undefined) return byBottleneck
    }
    return undefined
  }

  const planned: PlannedProposal[] = []
  for (const proposal of input.proposals ?? []) {
    const linked = findingIndexFor(proposal)
    if (linked !== undefined) linkedProposalKeys.add(linked.index)
    planned.push({
      proposal,
      finding: linked?.finding,
      findingIndex: linked?.index,
    })
  }
  for (const { finding, index } of findings) {
    if (linkedProposalKeys.has(index)) continue
    const suggested = trimmed(finding.suggestedAction)
    planned.push({
      proposal:
        suggested === undefined
          ? {
              kind: 'no_action',
              description:
                trimmed(finding.title) ?? trimmed(finding.description) ?? 'Finding needs no action',
              findingId: finding.id,
            }
          : {
              kind: 'agent_steer',
              description: suggested,
              findingId: finding.id,
              ...(finding.obligationId === undefined ? {} : { obligationId: finding.obligationId }),
              ...(finding.bottleneckId === undefined ? {} : { bottleneckId: finding.bottleneckId }),
            },
      finding,
      findingIndex: index,
    })
  }

  const ownerDecisionObligations = new Set(
    (input.ownerDecisionObligationIds ?? []).map((id) => id.trim()).filter((id) => id !== ''),
  )
  for (const [proposalIndex, entry] of planned.entries()) {
    const { proposal, finding, findingIndex } = entry
    const kind = proposal.kind
    const proposalOwner = firstOwner(proposal.owner, finding?.owner, authority?.leadOwner)
    const description =
      trimmed(proposal.description) ??
      trimmed(finding?.title) ??
      trimmed(finding?.description) ??
      (kind === 'no_action' ? 'No action required' : '')
    const laneId = trimmed(proposal.laneId)
    const obligationId = trimmed(proposal.obligationId) ?? trimmed(finding?.obligationId)
    const bottleneckId = trimmed(proposal.bottleneckId) ?? trimmed(finding?.bottleneckId)
    const proposalId = trimmed(proposal.id)
    const id = sessionReviewActionId(
      input.reviewId,
      [
        String(proposalIndex),
        proposalId === undefined ? '' : `proposal:${proposalId}`,
        finding?.id ?? 'standalone',
        kind,
        laneId ?? '',
        description,
        String(findingIndex ?? ''),
      ].join('\u0000'),
    )
    if (actionById.has(id)) continue
    if (findingIndex !== undefined) {
      const ids = linkedActionIds.get(findingIndex) ?? []
      if (!ids.includes(id)) ids.push(id)
      linkedActionIds.set(findingIndex, ids)
    }

    let delivery: SessionReviewDelivery
    let status: SessionReviewAction['status'] = 'refused'
    let owner = proposalOwner
    let reason: string | undefined
    let blockedReason: string | undefined
    const refuse = (message: string): void => {
      status = 'refused'
      blockedReason = message
    }
    const block = (message: string): void => {
      status = 'blocked'
      blockedReason = message
    }

    const obligationRequiresOwnerDecision =
      obligationId !== undefined && ownerDecisionObligations.has(obligationId)
    if (
      proposal.requiresOwnerDecision === true ||
      obligationRequiresOwnerDecision ||
      kind === 'owner_clarification'
    ) {
      delivery = 'owner_clarification'
      status = description === '' ? 'refused' : 'pending'
      if (description === '') blockedReason = 'owner clarification has no question or description'
    } else if (kind === 'no_action') {
      delivery = 'no_action'
      status = 'no_action'
    } else if (
      kind === 'dispatch_lane' ||
      kind === 'queue_worker' ||
      kind === 'unblock_dependency'
    ) {
      if (authority?.subagent === true) {
        delivery = 'agent_steer'
        status = 'pending'
        owner = firstOwner(authority.leadOwner, 'lead')
        reason = `subagent cannot execute ${kind}; request rolled up to lead`
        if (description === '') refuse('action has no description')
      } else {
        delivery = 'direct_mechanical'
        status = 'pending'
        const laneAuthorized =
          laneId !== undefined &&
          (authority?.readyLaneIds !== undefined
            ? authority.readyLaneIds.includes(laneId)
            : (authorization?.units.includes(laneId) ?? false))
        if (description === '') {
          refuse('action has no description')
        } else if (authorization === undefined) {
          refuse('no authenticated execution authorization exists for this mechanical action')
        } else if (laneId === undefined) {
          refuse(`${kind} requires an authorized laneId`)
        } else if (!laneAuthorized) {
          refuse(
            authority?.unavailableLaneReasons?.[laneId] ??
              `lane "${laneId}" is not an authorized ready independent lane`,
          )
        } else if (kind === 'unblock_dependency') {
          status = 'pending'
        } else if (dispatchedLanes.has(laneId)) {
          block(`lane "${laneId}" already has a direct dispatch in this plan`)
        } else if (remaining.capacity <= 0) {
          block(`no compatible capacity is available for lane "${laneId}"`)
        } else {
          remaining.capacity -= 1
          dispatchedLanes.add(laneId)
          status = 'pending'
        }
      }
    } else if (kind === 'agent_steer' || kind === 'flag_process_failure') {
      delivery = 'agent_steer'
      status = description === '' ? 'refused' : 'pending'
      if (description === '') blockedReason = 'action has no description'
    } else {
      delivery = 'no_action'
      refuse(`unsupported action kind "${String(kind)}"`)
    }

    const actionable = delivery !== 'no_action'
    const findingId = trimmed(proposal.findingId) ?? trimmed(finding?.id)
    const record: SessionReviewAction = {
      id,
      kind,
      delivery,
      description: description === '' ? 'Unnamed session review action' : description,
      ...(reason === undefined ? {} : { reason }),
      owner,
      status,
      ...(obligationId === undefined ? {} : { obligationId }),
      ...(bottleneckId === undefined ? {} : { bottleneckId }),
      ...(findingId === undefined ? {} : { findingId }),
      ...(laneId === undefined ? {} : { laneId }),
      ...(actionable
        ? {
            expectedEffect: trimmed(proposal.expectedEffect) ?? description,
            verificationCriterion:
              trimmed(proposal.verificationCriterion) ??
              (bottleneckId === undefined
                ? 'next review verifies whether the finding is resolved or persisted'
                : `next review verifies whether bottleneck ${bottleneckId} is released, persisted, or changed`),
          }
        : {}),
      ...(blockedReason === undefined ? {} : { blockedReason }),
      createdAt: input.createdAt,
    }
    actions.push(record)
    actionById.set(id, record)
  }

  const dispositions: SessionReviewFindingDisposition[] = []
  for (const { finding, index } of findings) {
    const findingId = trimmed(finding.id) ?? `finding-${String(index + 1)}`
    const ids = linkedActionIds.get(index) ?? []
    const linked = ids
      .map((id) => actionById.get(id))
      .filter((action): action is SessionReviewAction => action !== undefined)
    if (linked.length === 0) {
      dispositions.push({
        findingId,
        owner: firstOwner(finding.owner, authority?.leadOwner),
        actionIds: [],
        delivery: 'no_action',
        status: 'blocked',
        blockedReason: 'finding has no owner action or no-action classification',
      })
      continue
    }
    const primary = linked.find((action) => action.delivery !== 'no_action') ?? linked[0]
    if (primary === undefined) continue
    const pending = linked.filter((action) => action.status === 'pending')
    const executed = linked.filter((action) => action.status === 'executed')
    const failed = linked.filter(
      (action) => action.status === 'refused' || action.status === 'blocked',
    )
    const allNoAction = linked.every((action) => action.status === 'no_action')
    const blockedReasons = failed
      .map((action) => action.blockedReason)
      .filter((value): value is string => value !== undefined)
    const status: SessionReviewAction['status'] =
      pending.length > 0
        ? 'pending'
        : executed.length > 0
          ? 'executed'
          : allNoAction
            ? 'no_action'
            : (failed[0]?.status ?? primary.status)
    const blockedReason =
      pending.length === 0 && executed.length === 0 && failed.length > 0
        ? blockedReasons.join('; ') || 'action was not authorized'
        : undefined
    dispositions.push({
      findingId,
      owner: firstOwner(finding.owner, primary.owner, authority?.leadOwner),
      actionIds: ids,
      delivery: primary.delivery,
      status,
      ...(blockedReason === undefined ? {} : { blockedReason }),
    })
  }

  return {
    actions,
    executable: actions.filter(
      (action) => action.delivery === 'direct_mechanical' && action.status === 'pending',
    ),
    steers: actions.filter(
      (action) => action.delivery === 'agent_steer' && action.status === 'pending',
    ),
    ownerClarifications: actions.filter(
      (action) => action.delivery === 'owner_clarification' && action.status === 'pending',
    ),
    refused: actions.filter((action) => action.status === 'refused' || action.status === 'blocked'),
    findings: dispositions,
  }
}

/**
 * Stable Session Review bottleneck signature from cause and optional subject.
 */
export function sessionReviewBottleneckSignature(cause: string, subject?: string): string {
  const normalizedCause = cause.trim()
  const normalizedSubject = subject?.trim() ?? ''
  return normalizedSubject === '' ? normalizedCause : `${normalizedCause}::${normalizedSubject}`
}

export interface SessionReviewBottleneckObservation {
  readonly id?: string
  readonly cause: string
  readonly description?: string
  readonly owner?: string
  readonly subject?: string
  /** Authenticated/verified evidence that the expected release condition now holds. */
  readonly releaseObserved?: boolean
  /** Verified evidence that the bottleneck changed shape instead of releasing. */
  readonly changedObserved?: boolean
  readonly evidence?: string
  readonly remedyActionId?: string
  readonly expectedEffect?: string
  readonly verificationCriterion?: string
}

export interface SessionReviewBottleneckInput {
  readonly now: number
  readonly rootSessionId?: string
  readonly observations: readonly SessionReviewBottleneckObservation[]
  readonly previous?: readonly SessionReviewBottleneck[]
  /** Actions planned in this review; a pending action linked by bottleneckId becomes the remedy. */
  readonly actions?: readonly SessionReviewAction[]
}

export interface SessionReviewBottleneckAssessment {
  /** Persisted next state for every observed or previously unresolved bottleneck. */
  readonly bottlenecks: readonly SessionReviewBottleneck[]
  /** Bottlenecks not yet verified as released. */
  readonly active: readonly SessionReviewBottleneck[]
  /** Previous remedies verified in this review as released, persisted or changed. */
  readonly outcomes: readonly SessionReviewRemedyOutcome[]
}

function sessionReviewBottleneckId(signature: string, rootSessionId?: string): string {
  const scope =
    rootSessionId === undefined || rootSessionId.trim() === '' ? '' : `${rootSessionId}\u0000`
  return `srb-${createHash('sha256').update(`${scope}${signature}`).digest('hex').slice(0, 16)}`
}

/**
 * Reconcile Session Review bottlenecks across reviews. Identity is derived from
 * the stable signature (or retained from a matching prior id); firstSeenAt is
 * never reset while the bottleneck remains unresolved. Observed outcomes of
 * previous remedies are emitted as released, persisted or changed.
 */
export function assessSessionReviewBottlenecks(
  input: SessionReviewBottleneckInput,
): SessionReviewBottleneckAssessment {
  const previous = input.previous ?? []
  const inputRoot = trimmed(input.rootSessionId)
  const previousBySignature = new Map<string, SessionReviewBottleneck>()
  const previousById = new Map<string, SessionReviewBottleneck>()
  for (const record of previous) {
    previousBySignature.set(record.signature, record)
    previousById.set(record.id, record)
  }
  const linkedRemedies = new Map<string, SessionReviewAction[]>()
  for (const action of input.actions ?? []) {
    if (action.status !== 'pending' && action.status !== 'executed') continue
    const bottleneckId = trimmed(action.bottleneckId)
    if (bottleneckId === undefined) continue
    const list = linkedRemedies.get(bottleneckId) ?? []
    if (!list.some((entry) => entry.id === action.id)) list.push(action)
    linkedRemedies.set(bottleneckId, list)
  }

  const matched = new Set<string>()
  const seenSignatures = new Set<string>()
  const bottlenecks: SessionReviewBottleneck[] = []
  const outcomes: SessionReviewRemedyOutcome[] = []

  for (const observation of input.observations) {
    const cause = observation.cause.trim()
    if (cause === '') continue
    const subject = trimmed(observation.subject)
    const signature = sessionReviewBottleneckSignature(cause, subject)
    if (seenSignatures.has(signature)) continue
    seenSignatures.add(signature)
    const observationId = trimmed(observation.id)
    const bySignature = previousBySignature.get(signature)
    const prior =
      bySignature !== undefined && !matched.has(bySignature.id)
        ? bySignature
        : observationId !== undefined
          ? previousById.get(observationId)
          : undefined
    const priorUsable = prior !== undefined && !matched.has(prior.id) ? prior : undefined
    if (priorUsable !== undefined) matched.add(priorUsable.id)
    const signatureChanged = priorUsable !== undefined && priorUsable.signature !== signature
    const rootSessionId = inputRoot ?? priorUsable?.rootSessionId
    const id =
      priorUsable?.id ??
      trimmed(observation.id) ??
      sessionReviewBottleneckId(signature, rootSessionId)
    const firstSeenAt = priorUsable?.firstSeenAt ?? input.now
    const linked = linkedRemedies.get(id) ?? []
    const linkedIds = [...new Set(linked.map((action) => action.id))]
    const latestLinked = linked.at(-1)
    const explicitRemedy = trimmed(observation.remedyActionId)
    const priorRemedy = priorUsable?.remedyActionId
    const priorRemedyIds = [
      ...new Set([
        ...(priorUsable?.remedyActionIds ?? []),
        ...(priorRemedy === undefined ? [] : [priorRemedy]),
      ]),
    ]
    const baseRemedyIds =
      priorUsable === undefined || priorUsable.status === 'released' ? [] : priorRemedyIds
    const nextRemedyActionId = explicitRemedy ?? latestLinked?.id ?? baseRemedyIds.at(-1)
    const nextRemedyActionIds = [
      ...new Set([
        ...baseRemedyIds,
        ...(explicitRemedy === undefined ? [] : [explicitRemedy]),
        ...linkedIds,
      ]),
    ]
    const expectedEffect =
      trimmed(observation.expectedEffect) ??
      trimmed(latestLinked?.expectedEffect) ??
      priorUsable?.expectedEffect
    const verificationCriterion =
      trimmed(observation.verificationCriterion) ??
      trimmed(latestLinked?.verificationCriterion) ??
      priorUsable?.verificationCriterion
    const description = trimmed(observation.description) ?? priorUsable?.description ?? cause
    const owner = firstOwner(observation.owner, priorUsable?.owner)
    const evidence = trimmed(observation.evidence)

    let status: SessionReviewBottleneck['status']
    let newOutcome: SessionReviewRemedyOutcome | undefined
    const outcomeActionIds = [
      ...new Set([
        ...priorRemedyIds,
        ...(priorRemedyIds.length === 0 && priorUsable?.lastOutcome?.actionId !== undefined
          ? [priorUsable.lastOutcome.actionId]
          : []),
      ]),
    ]
    const emitOutcome = (
      outcome: SessionReviewRemedyOutcome['outcome'],
      evidenceFor: (actionId: string | undefined) => string,
    ): void => {
      const ids: Array<string | undefined> =
        outcomeActionIds.length === 0 ? [undefined] : outcomeActionIds
      for (const actionId of ids) {
        const emitted: SessionReviewRemedyOutcome = {
          bottleneckId: id,
          ...(actionId === undefined ? {} : { actionId }),
          outcome,
          observedAt: input.now,
          evidence: evidenceFor(actionId),
        }
        outcomes.push(emitted)
        newOutcome = emitted
      }
    }
    if (observation.releaseObserved === true) {
      status = 'released'
      emitOutcome('released', () => evidence ?? 'release condition observed')
    } else if (observation.changedObserved === true || signatureChanged) {
      status = 'changed'
      if (
        priorUsable !== undefined &&
        (priorRemedyIds.length > 0 || observation.changedObserved === true)
      ) {
        emitOutcome(
          'changed',
          () =>
            evidence ??
            (signatureChanged
              ? `bottleneck changed from "${priorUsable?.signature ?? ''}" to "${signature}"`
              : 'bottleneck changed'),
        )
      }
    } else if (priorUsable?.status === 'released') {
      // A previously released signature observed again is unresolved again;
      // retain its original identity and first-seen time.
      status = 'open'
    } else if (priorRemedyIds.length > 0) {
      status = 'open'
      emitOutcome(
        'persisted',
        (actionId) => evidence ?? `bottleneck persisted after action ${actionId ?? ''}`,
      )
    } else {
      status = 'open'
    }
    bottlenecks.push({
      id,
      signature,
      cause,
      description,
      subject: subject ?? cause,
      owner,
      firstSeenAt,
      lastSeenAt: input.now,
      status,
      ...(nextRemedyActionId === undefined ? {} : { remedyActionId: nextRemedyActionId }),
      ...(nextRemedyActionIds.length === 0 ? {} : { remedyActionIds: nextRemedyActionIds }),
      ...(expectedEffect === undefined ? {} : { expectedEffect }),
      ...(verificationCriterion === undefined ? {} : { verificationCriterion }),
      ...(newOutcome === undefined
        ? priorUsable?.lastOutcome === undefined
          ? {}
          : { lastOutcome: priorUsable.lastOutcome }
        : { lastOutcome: newOutcome }),
      ...(rootSessionId === undefined ? {} : { rootSessionId }),
    })
  }

  for (const prior of previous) {
    if (matched.has(prior.id)) continue
    bottlenecks.push(prior)
  }

  return {
    bottlenecks,
    active: bottlenecks.filter((bottleneck) => bottleneck.status !== 'released'),
    outcomes,
  }
}

export interface SessionReviewCoverageInput {
  readonly reviewId: string
  readonly coveredSessionIds: readonly string[]
  readonly coveredObligations: readonly string[]
  readonly uncoveredObligations?: readonly string[]
  readonly findingIds?: readonly string[]
  readonly actionIds?: readonly string[]
}

function uniqueNonEmpty(values: readonly string[]): string[] {
  const result: string[] = []
  for (const value of values) {
    const normalized = value.trim()
    if (normalized !== '' && !result.includes(normalized)) result.push(normalized)
  }
  return result
}

/**
 * Concise coverage fact persisted even when a review finds nothing: a review
 * with zero findings still records what it examined instead of only prose.
 */
export function sessionReviewCoverageFact(input: SessionReviewCoverageInput): string {
  const sessions = uniqueNonEmpty(input.coveredSessionIds).length
  const obligations = uniqueNonEmpty(input.coveredObligations).length
  const uncovered = uniqueNonEmpty(input.uncoveredObligations ?? [])
  const findings = input.findingIds?.length ?? 0
  const actions = input.actionIds?.length ?? 0
  const reviewId = trimmed(input.reviewId) ?? 'session review'
  const plural = (count: number, noun: string): string =>
    `${String(count)} ${noun}${count === 1 ? '' : 's'}`
  const uncoveredFact =
    uncovered.length === 0
      ? '0 uncovered'
      : `${String(uncovered.length)} uncovered (${uncovered.slice(0, 3).join(', ')}${
          uncovered.length > 3 ? ', ...' : ''
        })`
  return [
    `${reviewId} covered ${plural(sessions, 'session')} and ${plural(obligations, 'obligation')}`,
    plural(findings, 'finding'),
    uncoveredFact,
    findings === 0 ? 'no corrective action required' : `${plural(actions, 'action')} planned`,
  ].join('; ')
}
