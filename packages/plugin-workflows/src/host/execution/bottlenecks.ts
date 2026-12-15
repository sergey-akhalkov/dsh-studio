import { createHash } from 'node:crypto'
import type { BottleneckRecord } from './contracts.js'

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
