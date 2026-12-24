import type { ReactNode } from 'react'
import { formatTime, type Translate } from './panel.tsx'

/**
 * Read-only continuous execution surface. Every value comes from the Host's
 * bounded projection; the component renders status text and never initiates
 * scheduling, assessment, review, recovery or any write.
 */

export interface ExecutionList<T> {
  readonly items: readonly T[]
  readonly total: number
  readonly truncated: boolean
}

export interface ExecutionProjectionView {
  readonly availability: 'available' | 'unavailable'
  readonly reason?: string
  readonly generatedAt: number
  readonly executions: ExecutionList<ExecutionView>
  readonly workspace?: WorkspaceObservationsView
  readonly capacity: {
    readonly repository: {
      readonly limit: number | null
      readonly maxWriteLanes: number | null
      readonly ownOccupied: number
      readonly foreignOccupied: number | null
      readonly totalOccupied: number | null
      readonly headroom: number | null
      readonly unknown: boolean
    }
    readonly runtime: {
      readonly limit: number | null
      readonly occupied: number | null
      readonly pending: number | null
      readonly foreignOccupied: number | null
      readonly assessmentOccupants: number | null
      readonly reviewOccupants: number | null
      readonly reservedAssessment: number | null
      readonly reservedReview: number | null
      readonly headroom: number | null
      readonly unknown: boolean
    }
  }
  readonly foreignPressure: {
    readonly executionCount: number | null
    readonly writingOccupied: number | null
    readonly runtimeOccupied: number | null
    readonly queued: number | null
    readonly blocked: number | null
  }
  readonly sessionReviews?: SessionReviewsView
}

export interface WorkspaceObservationsView {
  readonly leadObligations: ExecutionList<LeadObligationView>
  readonly decisions: ExecutionList<PendingDecisionView>
  readonly reviews: ExecutionList<ReviewStageView>
  readonly integration: ExecutionList<IntegrationActivityView>
}

export interface SessionReviewObligationView {
  readonly id: string
  readonly sessionId?: string
  readonly description: string
  readonly status: 'open' | 'completed'
  readonly source: string
  readonly observedAt: number
  readonly updatedAt: number
  readonly completedAt?: number
  readonly owner?: string
  readonly nextAction?: string
  readonly requiresOwnerDecision?: boolean
  readonly evidence: readonly string[]
}

export interface SessionReviewRedFlagView {
  readonly id: string
  readonly kind: string
  readonly severity: 'low' | 'medium' | 'high' | 'critical'
  readonly subject: string
  readonly summary: string
  readonly evidence: readonly string[]
  readonly firstSeenAt: number
  readonly lastSeenAt: number
  readonly suggestedOwner?: string
  readonly suggestedAction?: string
  readonly active: boolean
}

export interface SessionReviewFindingView {
  readonly id: string
  readonly severity: 'low' | 'medium' | 'high' | 'critical'
  readonly title: string
  readonly description: string
  readonly evidence: readonly string[]
  readonly obligationId?: string
  readonly bottleneckId?: string
  readonly owner?: string
  readonly suggestedAction?: string
}

export interface SessionReviewActionView {
  readonly id: string
  readonly kind: string
  readonly delivery: string
  readonly description: string
  readonly reason?: string
  readonly owner: string
  readonly status: string
  readonly obligationId?: string
  readonly bottleneckId?: string
  readonly laneId?: string
  readonly expectedEffect?: string
  readonly verificationCriterion?: string
  readonly blockedReason?: string
  readonly createdAt: number
  readonly executedAt?: number
}

export interface SessionReviewRemedyOutcomeView {
  readonly bottleneckId: string
  readonly actionId?: string
  readonly outcome: string
  readonly observedAt: number
  readonly evidence: string
}

export interface SessionReviewUsageView {
  readonly timer: UsageCauseView
  readonly events: UsageCauseView
  readonly retries: number | null
  readonly unknownUsage: boolean
}

export interface SessionReviewView {
  readonly reviewId: string
  readonly rootSessionId: string
  readonly cause: string
  readonly status: string
  readonly capturedAt: number
  readonly validatedAt?: number
  readonly nextReviewAt: number | null
  readonly overdueSince?: number
  readonly overdueCause?: string
  readonly routeKind?: string
  readonly provider?: string
  readonly model?: string
  readonly attempts: number
  readonly retries: number
  readonly coveredSessionIds: readonly string[]
  readonly coveredObligations: readonly string[]
  readonly uncoveredObligations: readonly string[]
  readonly coveredObligationCount: number
  readonly uncoveredObligationCount: number
  readonly missingObligations: ExecutionList<SessionReviewObligationView>
  readonly redFlags: ExecutionList<SessionReviewRedFlagView>
  readonly findings: ExecutionList<SessionReviewFindingView>
  readonly actions: ExecutionList<SessionReviewActionView>
  readonly remedyOutcomes: ExecutionList<SessionReviewRemedyOutcomeView>
  readonly usage: SessionReviewUsageView
  readonly summary?: string
  readonly error?: string
  readonly capabilityGap?: string
}

export interface SessionReviewSessionView {
  readonly sessionId: string
  readonly rootSessionId: string
  readonly parentSessionId?: string
  readonly role: string
  readonly status: string
  readonly reviewState: string
  readonly activeMs: number
  readonly nextDueActiveMs: number
  readonly remainingActiveMs: number
  readonly nextDueAt: number | null
  readonly nextReviewAt: number | null
  readonly lastAccountedAt: number
  readonly due: boolean
  readonly dueSince?: number
  readonly pauseReason?: string
  readonly childDelegation?: string
  readonly delegationSource?: string
  readonly firstSeenAt: number
  readonly updatedAt: number
  readonly stoppedAt?: number
  readonly completedAt?: number
  readonly lastProgressAt?: number
  readonly lastMilestoneAt?: number
  readonly lastReviewAt?: number
  readonly lastActivityKind?: string
  readonly obligations: ExecutionList<SessionReviewObligationView>
  readonly coveredObligations: readonly string[]
  readonly uncoveredObligations: readonly string[]
  readonly redFlags: ExecutionList<SessionReviewRedFlagView>
  readonly findings: ExecutionList<SessionReviewFindingView>
  readonly actions: ExecutionList<SessionReviewActionView>
  readonly remedyOutcomes: ExecutionList<SessionReviewRemedyOutcomeView>
  readonly usage: SessionReviewUsageView
  readonly latestReview?: SessionReviewView
}

export interface SessionReviewsView {
  readonly generatedAt: number
  readonly sessions: ExecutionList<SessionReviewSessionView>
  readonly reviews: ExecutionList<SessionReviewView>
  readonly totals: {
    readonly sessions: number
    readonly reviews: number
    readonly obligations: number
    readonly coveredObligations: number
    readonly uncoveredObligations: number
    readonly redFlags: number
    readonly activeRedFlags: number
    readonly findings: number
    readonly actions: number
    readonly remedyOutcomes: number
  }
}

export interface LeadObligationView {
  readonly id: string
  readonly action: string
  readonly state: string
  readonly reason?: string
  readonly dueAt?: number
  readonly overdue: boolean
  readonly recheckAt?: number
  readonly recheckCondition?: string
  readonly continuationAvailable: boolean | null
  readonly continuationReason?: string
}

export interface PendingDecisionView {
  readonly id: string
  readonly question: string
  readonly reason?: string
  readonly requestedAt?: number
  readonly ageMs: number | null
  readonly releaseCondition?: string
  readonly overdue: boolean
}

export interface ReviewStageView {
  readonly unitId: string
  readonly reviewId?: string
  readonly stage: string
  readonly admission: {
    readonly status: 'waiting' | 'admitted' | 'unknown'
    readonly at?: number
    readonly latencyMs?: number
  }
  readonly runtimeActivation: {
    readonly status: string
    readonly at?: number
    readonly latencyMs?: number
    readonly reason?: string
  }
  readonly waitingForRuntime: boolean
  readonly retries: number | null
  readonly verdict?: string
}

export interface IntegrationActivityView {
  readonly id: string
  readonly unitId?: string
  readonly target?: string
  readonly state: string
  readonly receivedAt?: number
  readonly startedAt?: number
  readonly completedAt?: number
  readonly reason?: string
}

export interface ExecutionView {
  readonly executionId: string
  readonly state: string
  readonly completion: string
  readonly parallel: boolean
  readonly scopeRevision: number
  readonly generation: number
  readonly cancellationGeneration: number
  readonly writingLimit: number
  readonly maxWriteLanes: number
  readonly outcomes: ExecutionList<{ readonly id: string; readonly description: string }>
  readonly units: ExecutionList<{
    readonly id: string
    readonly change?: string
    readonly tasks: readonly string[]
    readonly paths: readonly string[]
  }>
  readonly coverage: {
    readonly status: 'complete' | 'partial' | 'unknown'
    readonly counts: {
      readonly outcomes: number
      readonly units: number
      readonly tasks: number
      readonly coveredTasks: number
      readonly uncoveredTasks: number
      readonly coveredObligations: number
      readonly uncoveredObligations: number
    }
    readonly uncoveredObligations: readonly string[]
    readonly coveredObligations: readonly string[]
    readonly lastValidatedAssessmentId?: string
    readonly lastValidatedAt?: number
    readonly missing: readonly string[]
  }
  readonly lanes: ExecutionList<LaneView>
  readonly queue: ExecutionList<{
    readonly laneId: string
    readonly requiredResource: string
    readonly effectiveLimit: number
    readonly firstWaitingAt: number
    readonly waitedMs: number | null
    readonly releaseCondition?: string
    readonly queuePosition: number
    readonly occupyingReservationCount: number
    readonly foreignReservationCount: number
  }>
  readonly limitingDependencies: ExecutionList<{
    readonly laneId: string
    readonly dependency: string
    readonly state: 'pending' | 'unknown' | 'satisfied'
    readonly dependencyLaneState?: string
    readonly reason?: string
    readonly releaseCondition?: string
  }>
  readonly bottlenecks: ExecutionList<{
    readonly id: string
    readonly cause: string
    readonly affectedLanes: readonly string[]
    readonly ageMs: number | null
    readonly owner: string
    readonly remedies: {
      readonly attempted: readonly string[]
      readonly expectedReleaseCondition: string
      readonly observedOutcome?: string
      readonly status: 'pending' | 'observed'
    }
    readonly nextReviewAt: number | null
    readonly reviewOverdue: boolean
  }>
  readonly assessments: {
    readonly status: 'pending' | 'validated' | 'overdue' | 'unavailable'
    readonly timer: {
      readonly state: 'armed' | 'suspended' | 'disarmed'
      readonly intervalSeconds: number | null
      readonly nextAssessmentAt: number | null
      readonly deadlineKnown: boolean
      readonly overdue: boolean
      readonly reason?: 'owner_decision' | 'external_wait'
      readonly releaseCondition?: string
    }
    readonly route: {
      readonly provider: string | null
      readonly model: string | null
      readonly reasoningEffort: string | null
      readonly status: 'available' | 'unavailable' | 'unknown'
      readonly reason?: string
      readonly recovery?: string
    }
    readonly usage: {
      readonly timer: UsageCauseView
      readonly events: UsageCauseView
      readonly unknownUsage: boolean
    }
    readonly triggers: ExecutionList<{
      readonly triggerId: string
      readonly kind: string
      readonly observedAt: number | null
      readonly ageMs: number | null
      readonly dueAt: number | null
      readonly status: 'pending' | 'validated' | 'overdue'
      readonly coveredByAssessmentId?: string
      readonly overdue: boolean
    }>
    readonly lastAssessment?: AssessmentView
    readonly lastValidatedAssessmentId?: string
    readonly lastValidatedAt?: number
    readonly oldestUncoveredAt?: number
    readonly oldestUncoveredAgeMs?: number
    readonly overdueByMs?: number
    readonly gaps: {
      readonly covered: number
      readonly uncovered: number
      readonly uncoveredObligations: readonly string[]
      readonly missing: readonly string[]
    }
  }
  readonly leadObligations: ExecutionList<LeadObligationView>
  readonly decisions: ExecutionList<PendingDecisionView>
  readonly reviews: ExecutionList<ReviewStageView>
  readonly integration: ExecutionList<IntegrationActivityView>
}

export interface UsageCauseView {
  readonly runs: number | null
  readonly inputTokens: number | null
  readonly outputTokens: number | null
  readonly unknownUsage: boolean
}

export interface LaneView {
  readonly id: string
  readonly unitId: string
  readonly kind: string
  readonly state: string
  readonly mode: string
  readonly owner?: string
  readonly taskCoverage: readonly string[]
  readonly paths: readonly string[]
  readonly dependencies: readonly string[]
  readonly worktree?: string
  readonly branch?: string
  readonly baseRevision?: string
  readonly child?: {
    readonly childId: string
    readonly parentPlanKey: string
    readonly partitionRevision: number
    readonly taskIds: readonly string[]
    readonly deliverableSubsets: readonly string[]
    readonly paths: readonly string[]
    readonly mode: string
  }
  readonly assignment: {
    readonly method: 'fresh_activation' | 'resident_continuation' | 'cold_resume' | 'unassigned'
    readonly state?: string
    readonly confirmed: boolean
    readonly tag?: string
    readonly root?: string
    readonly failure?: string
  }
}

export interface AssessmentView {
  readonly assessmentId: string
  readonly scopeRevision: number
  readonly coveredObligationCount: number
  readonly uncoveredObligationCount: number
  readonly uncoveredObligations: readonly string[]
  readonly nextReviewAt: number | null
  readonly suspension?: 'owner_decision' | 'external_wait'
  readonly alternatives: readonly string[]
  readonly actions: readonly string[]
  readonly releaseConditions: readonly string[]
  readonly proposedPartitions: ExecutionList<{
    readonly childId: string
    readonly parentPlanKey: string
    readonly partitionRevision: number
    readonly taskIds: readonly string[]
    readonly deliverableSubsets: readonly string[]
    readonly paths: readonly string[]
    readonly status: string
    readonly laneId?: string
    readonly laneState?: string
  }>
  readonly retainedConstraints: ExecutionList<{
    readonly obligationId: string
    readonly reason: string
    readonly releaseCondition: string
  }>
}

function valueText(value: string | number | null | undefined, t: Translate): string {
  if (value === null || value === undefined || value === '') return t('execution.unknown')
  return String(value)
}

function durationText(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return 'unknown'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${String(seconds)}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${String(minutes)}m ${String(seconds % 60)}s`
  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60)}m`
}

function statusLabel(t: Translate, key: string, value: string): string {
  return t(`${key}.${value}`)
}

function usageText(label: string, cause: UsageCauseView, t: Translate): string {
  return [
    `${label}: ${valueText(cause.runs, t)}`,
    `${t('execution.usage.input')}: ${valueText(cause.inputTokens, t)}`,
    `${t('execution.usage.output')}: ${valueText(cause.outputTokens, t)}`,
    cause.unknownUsage ? t('execution.usage.unknown') : undefined,
  ]
    .filter((entry): entry is string => entry !== undefined)
    .join(' · ')
}

function ForeignPressure(props: {
  readonly execution: ExecutionProjectionView
  readonly t: Translate
}): ReactNode {
  const { execution, t } = props
  const foreign = execution.foreignPressure
  const hasPressure =
    (foreign.executionCount ?? 0) > 0 ||
    (foreign.writingOccupied ?? 0) > 0 ||
    (foreign.runtimeOccupied ?? 0) > 0 ||
    foreign.queued !== null ||
    foreign.blocked !== null
  if (!hasPressure) return null
  return (
    <div className="dsh-wf-group" data-section="execution-foreign-pressure">
      <h4 className="dsh-wf-group-title">{t('execution.foreign')}</h4>
      <p className="dsh-wf-summary">
        {[
          `${t('execution.foreign.executions')}: ${valueText(foreign.executionCount, t)}`,
          `${t('execution.foreign.writing')}: ${valueText(foreign.writingOccupied, t)}`,
          `${t('execution.foreign.runtime')}: ${valueText(foreign.runtimeOccupied, t)}`,
          `${t('execution.foreign.queued')}: ${valueText(foreign.queued, t)}`,
          `${t('execution.foreign.blocked')}: ${valueText(foreign.blocked, t)}`,
        ].join(' · ')}
      </p>
    </div>
  )
}

function CapacitySection(props: {
  readonly execution: ExecutionView
  readonly projection: ExecutionProjectionView
  readonly t: Translate
}): ReactNode {
  const { execution, projection, t } = props
  const { repository, runtime } = projection.capacity
  return (
    <div className="dsh-wf-group">
      <h4 className="dsh-wf-group-title">{t('execution.capacity')}</h4>
      <dl className="dsh-wf-facts">
        <dt>{t('execution.capacity.repository')}</dt>
        <dd>
          {[
            `${t('execution.capacity.limit')}: ${valueText(repository.limit, t)} (${t('execution.capacity.maxWriters')}: ${valueText(execution.maxWriteLanes, t)})`,
            `${t('execution.capacity.occupied')}: ${valueText(repository.totalOccupied, t)}`,
            `${t('execution.capacity.ownership')}: ${t('execution.capacity.own')} ${String(repository.ownOccupied)} / ${t('execution.capacity.foreign')} ${valueText(repository.foreignOccupied, t)}`,
            `${t('execution.capacity.headroom')}: ${valueText(repository.headroom, t)}`,
          ].join(' · ')}
        </dd>
        <dt>{t('execution.capacity.runtime')}</dt>
        <dd>
          {[
            `${t('execution.capacity.limit')}: ${valueText(runtime.limit, t)}`,
            `${t('execution.capacity.occupied')}: ${valueText(runtime.occupied, t)}`,
            `${t('execution.capacity.headroom')}: ${valueText(runtime.headroom, t)}`,
          ].join(' · ')}
        </dd>
        <dt>{t('execution.capacity.reserved')}</dt>
        <dd>
          {`${valueText(runtime.reservedAssessment, t)} / ${valueText(runtime.reservedReview, t)} · ${t('execution.capacity.occupants')}: ${valueText(runtime.assessmentOccupants, t)} / ${valueText(runtime.reviewOccupants, t)}`}
        </dd>
        <dt>{t('execution.capacity.runtimePressure')}</dt>
        <dd>
          {[
            `${t('execution.capacity.pending')}: ${valueText(runtime.pending, t)}`,
            `${t('execution.capacity.foreignRuntime')}: ${valueText(runtime.foreignOccupied, t)}`,
            runtime.unknown ? t('execution.capacity.unknown') : t('execution.capacity.observed'),
          ].join(' · ')}
        </dd>
      </dl>
    </div>
  )
}

function CoverageSection(props: {
  readonly execution: ExecutionView
  readonly t: Translate
}): ReactNode {
  const { execution, t } = props
  const { coverage } = execution
  const uncoveredTasks = coverage.counts.uncoveredTasks
  return (
    <div className="dsh-wf-group">
      <h4 className="dsh-wf-group-title">{t('execution.coverage')}</h4>
      <p className="dsh-wf-summary">
        {`${t('execution.coverage.status')}: ${t(`execution.coverage.${coverage.status}`)} · ${t('execution.coverage.counts')}: ${String(coverage.counts.outcomes)} ${t('execution.outcomes')}, ${String(coverage.counts.units)} ${t('execution.units')}, ${String(coverage.counts.tasks)} ${t('execution.tasks')} (${String(coverage.counts.coveredTasks)} ${t('execution.coverage.covered')}, ${String(uncoveredTasks)} ${t('execution.coverage.uncovered')}) · ${t('execution.coverage.obligations')}: ${String(coverage.counts.coveredObligations)} / ${String(coverage.counts.uncoveredObligations)}`}
      </p>
      {coverage.coveredObligations.length === 0 &&
      coverage.uncoveredObligations.length === 0 &&
      coverage.missing.length > 0 ? (
        <p className="dsh-wf-muted">
          {`${t('execution.coverage.missing')}: ${coverage.missing.join(', ')}`}
        </p>
      ) : null}
      {coverage.uncoveredObligations.length > 0 ? (
        <p className="dsh-wf-muted">
          {`${t('execution.coverage.uncoveredObligations')}: ${coverage.uncoveredObligations.join(', ')}`}
        </p>
      ) : null}
    </div>
  )
}

function QueueTable(props: {
  readonly execution: ExecutionView
  readonly t: Translate
}): ReactNode {
  const { execution, t } = props
  if (execution.queue.items.length === 0) {
    return (
      <div className="dsh-wf-group" data-section="execution-queue" data-state="empty">
        <h4 className="dsh-wf-group-title">{t('execution.queue')}</h4>
        <p className="dsh-wf-muted">{t('execution.queue.empty')}</p>
      </div>
    )
  }
  return (
    <div className="dsh-wf-group" data-section="execution-queue">
      <h4 className="dsh-wf-group-title">{t('execution.queue')}</h4>
      <div className="dsh-wf-table-wrap">
        <table
          className="dsh-wf-table"
          aria-label={`${t('execution.queue')}: ${execution.executionId}`}
        >
          <thead>
            <tr>
              <th scope="col">{t('execution.queue.position')}</th>
              <th scope="col">{t('execution.lane')}</th>
              <th scope="col">{t('execution.queue.resource')}</th>
              <th scope="col">{t('execution.queue.limit')}</th>
              <th scope="col">{t('execution.queue.waiting')}</th>
              <th scope="col">{t('execution.queue.release')}</th>
              <th scope="col">{t('execution.queue.occupants')}</th>
            </tr>
          </thead>
          <tbody>
            {execution.queue.items.map((wait, index) => (
              <tr key={`${wait.laneId}:${String(index)}`}>
                <td>{String(wait.queuePosition)}</td>
                <td>{wait.laneId}</td>
                <td>{wait.requiredResource}</td>
                <td>{String(wait.effectiveLimit)}</td>
                <td>{durationText(wait.waitedMs)}</td>
                <td>{valueText(wait.releaseCondition, t)}</td>
                <td>
                  {`${String(wait.occupyingReservationCount)} (${String(wait.foreignReservationCount)} ${t('execution.queue.foreignOccupants')})`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function LanesTable(props: {
  readonly execution: ExecutionView
  readonly t: Translate
}): ReactNode {
  const { execution, t } = props
  if (execution.lanes.items.length === 0) {
    return (
      <div className="dsh-wf-group" data-section="execution-lanes" data-state="empty">
        <h4 className="dsh-wf-group-title">{t('execution.lanes')}</h4>
        <p className="dsh-wf-muted">{t('execution.lanes.empty')}</p>
      </div>
    )
  }
  return (
    <div className="dsh-wf-group" data-section="execution-lanes">
      <h4 className="dsh-wf-group-title">{t('execution.lanes')}</h4>
      <div className="dsh-wf-table-wrap">
        <table
          className="dsh-wf-table"
          aria-label={`${t('execution.lanes')}: ${execution.executionId}`}
        >
          <thead>
            <tr>
              <th scope="col">{t('execution.lane')}</th>
              <th scope="col">{t('execution.owner')}</th>
              <th scope="col">{t('execution.stateCol')}</th>
              <th scope="col">{t('execution.mode')}</th>
              <th scope="col">{t('execution.worktree')}</th>
              <th scope="col">{t('execution.assignment')}</th>
              <th scope="col">{t('execution.tasks')}</th>
              <th scope="col">{t('execution.paths')}</th>
              <th scope="col">{t('execution.dependencies')}</th>
            </tr>
          </thead>
          <tbody>
            {execution.lanes.items.map((lane, index) => (
              <tr key={`${lane.id}:${String(index)}`} data-lane={lane.id}>
                <td>
                  {lane.id}
                  {lane.child === undefined
                    ? null
                    : ` · ${t('execution.partition.parent')}: ${lane.child.parentPlanKey} · ${t('execution.partition.child')}: ${lane.child.childId} (${t('execution.partitionRevision')} ${String(lane.child.partitionRevision)})`}
                </td>
                <td>{valueText(lane.owner, t)}</td>
                <td>{statusLabel(t, 'execution.laneState', lane.state)}</td>
                <td>{lane.mode}</td>
                <td>
                  {[
                    valueText(lane.worktree, t),
                    lane.branch === undefined
                      ? undefined
                      : `${t('execution.branch')}: ${lane.branch}`,
                    lane.baseRevision === undefined
                      ? undefined
                      : `${t('execution.base')}: ${lane.baseRevision}`,
                  ]
                    .filter((entry): entry is string => entry !== undefined)
                    .join(' · ')}
                </td>
                <td>
                  {[
                    t(`execution.assignment.${lane.assignment.method}`),
                    lane.assignment.state === undefined
                      ? undefined
                      : statusLabel(t, 'execution.attemptState', lane.assignment.state),
                    lane.assignment.confirmed
                      ? t('execution.assignment.confirmed')
                      : t('execution.assignment.waiting'),
                    lane.assignment.root === undefined
                      ? undefined
                      : `${t('execution.assignment.root')}: ${lane.assignment.root}`,
                    lane.assignment.tag === undefined
                      ? undefined
                      : `${t('execution.assignment.tag')}: ${lane.assignment.tag}`,
                    lane.assignment.failure === undefined
                      ? undefined
                      : `${t('execution.assignment.reason')}: ${lane.assignment.failure}`,
                  ]
                    .filter((entry): entry is string => entry !== undefined)
                    .join(' · ')}
                </td>
                <td>
                  {lane.taskCoverage.length === 0
                    ? t('execution.none')
                    : lane.taskCoverage.join(', ')}
                </td>
                <td>{lane.paths.length === 0 ? t('execution.none') : lane.paths.join(', ')}</td>
                <td>
                  {lane.dependencies.length === 0
                    ? t('execution.none')
                    : lane.dependencies.join(', ')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function DependenciesAndConstraints(props: {
  readonly execution: ExecutionView
  readonly t: Translate
}): ReactNode {
  const { execution, t } = props
  const constraints = execution.assessments.lastAssessment?.retainedConstraints.items ?? []
  return (
    <div className="dsh-wf-group">
      <h4 className="dsh-wf-group-title">{t('execution.dependencies.title')}</h4>
      {execution.limitingDependencies.items.length === 0 ? (
        <p className="dsh-wf-muted">{t('execution.dependencies.empty')}</p>
      ) : (
        <ul className="dsh-wf-runs">
          {execution.limitingDependencies.items.map((dependency, index) => (
            <li key={`${dependency.laneId}:${dependency.dependency}:${String(index)}`}>
              <span className="dsh-wf-subject">{dependency.laneId}</span>
              <span className="dsh-wf-muted"> → {dependency.dependency}</span>
              <span className="dsh-wf-chip">
                {statusLabel(t, 'execution.dependency', dependency.state)}
              </span>
              {dependency.dependencyLaneState === undefined ? null : (
                <span className="dsh-wf-muted">
                  {statusLabel(t, 'execution.laneState', dependency.dependencyLaneState)}
                </span>
              )}
              {dependency.reason === undefined ? null : (
                <span className="dsh-wf-muted">{`${t('execution.constraint.reason')}: ${dependency.reason}`}</span>
              )}
              {dependency.releaseCondition === undefined ? null : (
                <span className="dsh-wf-muted">{`${t('execution.constraint.release')}: ${dependency.releaseCondition}`}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {constraints.length === 0 ? null : (
        <>
          <h5 className="dsh-wf-group-title">{t('execution.constraints')}</h5>
          <ul className="dsh-wf-runs">
            {constraints.map((constraint, index) => (
              <li key={`${constraint.obligationId}:${String(index)}`}>
                <span className="dsh-wf-subject">{constraint.obligationId}</span>
                <span className="dsh-wf-muted">{`${t('execution.constraint.reason')}: ${constraint.reason}`}</span>
                <span className="dsh-wf-muted">{`${t('execution.constraint.release')}: ${constraint.releaseCondition}`}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

function BottlenecksSection(props: {
  readonly execution: ExecutionView
  readonly t: Translate
}): ReactNode {
  const { execution, t } = props
  if (execution.bottlenecks.items.length === 0) {
    return (
      <div className="dsh-wf-group" data-section="execution-bottlenecks" data-state="empty">
        <h4 className="dsh-wf-group-title">{t('execution.bottlenecks')}</h4>
        <p className="dsh-wf-muted">{t('execution.bottlenecks.empty')}</p>
      </div>
    )
  }
  return (
    <div className="dsh-wf-group" data-section="execution-bottlenecks">
      <h4 className="dsh-wf-group-title">{t('execution.bottlenecks')}</h4>
      <ul className="dsh-wf-runs">
        {execution.bottlenecks.items.map((bottleneck, index) => (
          <li key={`${bottleneck.id}:${String(index)}`} data-bottleneck={bottleneck.id}>
            <span className="dsh-wf-subject">{`${bottleneck.cause} (${bottleneck.id})`}</span>
            <span className="dsh-wf-chip">
              {statusLabel(t, 'execution.remedy', bottleneck.remedies.status)}
            </span>
            <span className="dsh-wf-muted">{`${t('execution.bottleneck.owner')}: ${bottleneck.owner}`}</span>
            <span className="dsh-wf-muted">{`${t('execution.bottleneck.age')}: ${durationText(bottleneck.ageMs)}`}</span>
            <span className="dsh-wf-muted">
              {`${t('execution.bottleneck.affected')}: ${
                bottleneck.affectedLanes.length === 0
                  ? t('execution.none')
                  : bottleneck.affectedLanes.join(', ')
              }`}
            </span>
            <span className="dsh-wf-muted">
              {`${t('execution.bottleneck.attempted')}: ${
                bottleneck.remedies.attempted.length === 0
                  ? t('execution.none')
                  : bottleneck.remedies.attempted.join(', ')
              }`}
            </span>
            <span className="dsh-wf-muted">
              {`${t('execution.bottleneck.expected')}: ${bottleneck.remedies.expectedReleaseCondition}`}
            </span>
            {bottleneck.remedies.observedOutcome === undefined ? null : (
              <span className="dsh-wf-muted">
                {`${t('execution.bottleneck.observed')}: ${bottleneck.remedies.observedOutcome}`}
              </span>
            )}
            <span className="dsh-wf-muted">
              {`${t('execution.bottleneck.next')}: ${formatTime(bottleneck.nextReviewAt ?? undefined, t)}${bottleneck.reviewOverdue ? ` (${t('execution.overdue')})` : ''}`}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function PartitionsSection(props: {
  readonly assessment: AssessmentView | undefined
  readonly t: Translate
}): ReactNode {
  const { assessment, t } = props
  const partitions = assessment?.proposedPartitions.items ?? []
  if (partitions.length === 0) return null
  return (
    <div className="dsh-wf-group">
      <h4 className="dsh-wf-group-title">{t('execution.partitions')}</h4>
      <div className="dsh-wf-table-wrap">
        <table className="dsh-wf-table" aria-label={t('execution.partitions')}>
          <thead>
            <tr>
              <th scope="col">{t('execution.partition.child')}</th>
              <th scope="col">{t('execution.partition.parent')}</th>
              <th scope="col">{t('execution.partition.status')}</th>
              <th scope="col">{t('execution.partition.lane')}</th>
              <th scope="col">{t('execution.partitionRevision')}</th>
              <th scope="col">{t('execution.tasks')}</th>
              <th scope="col">{t('execution.partition.subsets')}</th>
              <th scope="col">{t('execution.paths')}</th>
            </tr>
          </thead>
          <tbody>
            {partitions.map((partition, index) => (
              <tr key={`${partition.childId}:${String(index)}`}>
                <td>{partition.childId}</td>
                <td>{partition.parentPlanKey}</td>
                <td>{statusLabel(t, 'execution.partition', partition.status)}</td>
                <td>
                  {partition.laneId === undefined
                    ? t('execution.none')
                    : `${partition.laneId}${partition.laneState === undefined ? '' : ` (${statusLabel(t, 'execution.laneState', partition.laneState)})`}`}
                </td>
                <td>{String(partition.partitionRevision)}</td>
                <td>
                  {partition.taskIds.length === 0
                    ? t('execution.none')
                    : partition.taskIds.join(', ')}
                </td>
                <td>
                  {partition.deliverableSubsets.length === 0
                    ? t('execution.none')
                    : partition.deliverableSubsets.join(', ')}
                </td>
                <td>
                  {partition.paths.length === 0 ? t('execution.none') : partition.paths.join(', ')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function AssessmentsSection(props: {
  readonly execution: ExecutionView
  readonly t: Translate
}): ReactNode {
  const { execution, t } = props
  const { assessments } = execution
  const { timer, route, usage, gaps } = assessments
  const latest = assessments.lastAssessment
  return (
    <div className="dsh-wf-group" data-section="execution-assessments">
      <h4 className="dsh-wf-group-title">{t('execution.assessment')}</h4>
      <dl className="dsh-wf-facts">
        <dt>{t('execution.assessment.status')}</dt>
        <dd>{t(`execution.assessment.${assessments.status}`)}</dd>
        <dt>{t('execution.interval')}</dt>
        <dd>
          {timer.intervalSeconds === null
            ? t('execution.unknown')
            : `${String(timer.intervalSeconds)} ${t('execution.seconds')}`}
        </dd>
        <dt>{t('execution.timer')}</dt>
        <dd>
          {[
            t(`execution.timer.${timer.state}`),
            timer.state === 'armed'
              ? timer.deadlineKnown
                ? `${t('execution.timer.next')}: ${formatTime(timer.nextAssessmentAt ?? undefined, t)}`
                : t('execution.timer.deadlineUnknown')
              : undefined,
            timer.state === 'suspended' && timer.reason !== undefined
              ? `${t('execution.timer.reason')}: ${t(`execution.timer.reason.${timer.reason}`)}`
              : undefined,
            timer.state === 'suspended'
              ? `${t('execution.timer.release')}: ${valueText(timer.releaseCondition, t)}`
              : undefined,
            timer.overdue ? t('execution.overdue') : undefined,
          ]
            .filter((entry): entry is string => entry !== undefined)
            .join(' · ')}
        </dd>
        <dt>{t('execution.assessment.route')}</dt>
        <dd>
          {[
            `${t('execution.assessment.routeStatus')}: ${t(`execution.assessment.${route.status}`)}`,
            `${t('execution.assessment.provider')}: ${valueText(route.provider, t)}`,
            `${t('execution.assessment.model')}: ${valueText(route.model, t)}`,
            `${t('execution.assessment.effort')}: ${valueText(route.reasoningEffort, t)}`,
            route.reason === undefined
              ? undefined
              : `${t('execution.assessment.reason')}: ${route.reason}`,
            route.recovery === undefined
              ? undefined
              : `${t('execution.assessment.recovery')}: ${route.recovery}`,
          ]
            .filter((entry): entry is string => entry !== undefined)
            .join(' · ')}
        </dd>
        <dt>{t('execution.usage')}</dt>
        <dd>
          {[
            usageText(t('execution.usage.timer'), usage.timer, t),
            usageText(t('execution.usage.event'), usage.events, t),
            usage.unknownUsage && !usage.timer.unknownUsage && !usage.events.unknownUsage
              ? t('execution.usage.unknown')
              : undefined,
          ]
            .filter((entry): entry is string => entry !== undefined)
            .join(' · ')}
        </dd>
        <dt>{t('execution.coverage.gaps')}</dt>
        <dd>
          {[
            `${t('execution.assessment.covered')}: ${String(gaps.covered)}`,
            `${t('execution.assessment.uncovered')}: ${String(gaps.uncovered)}`,
            gaps.uncoveredObligations.length === 0
              ? undefined
              : gaps.uncoveredObligations.join(', '),
            gaps.missing.length === 0
              ? undefined
              : `${t('execution.coverage.missing')}: ${gaps.missing.join(', ')}`,
          ]
            .filter((entry): entry is string => entry !== undefined)
            .join(' · ')}
        </dd>
        {assessments.oldestUncoveredAgeMs === undefined ? null : (
          <>
            <dt>{t('execution.trigger.oldest')}</dt>
            <dd>
              {[
                durationText(assessments.oldestUncoveredAgeMs),
                assessments.oldestUncoveredAt === undefined
                  ? undefined
                  : formatTime(assessments.oldestUncoveredAt, t),
                assessments.overdueByMs === undefined
                  ? undefined
                  : `${t('execution.trigger.overdueBy')}: ${durationText(assessments.overdueByMs)}`,
              ]
                .filter((entry): entry is string => entry !== undefined)
                .join(' · ')}
            </dd>
          </>
        )}
        {latest === undefined ? null : (
          <>
            <dt>{t('execution.assessment.latest')}</dt>
            <dd>
              {[
                `${t('execution.assessment.id')}: ${latest.assessmentId}`,
                `${t('execution.scopeRevision')}: ${String(latest.scopeRevision)}`,
                `${t('execution.assessment.next')}: ${latest.nextReviewAt === null ? t('execution.none') : formatTime(latest.nextReviewAt, t)}`,
                latest.suspension === undefined
                  ? undefined
                  : `${t('execution.assessment.suspension')}: ${t(`execution.timer.reason.${latest.suspension}`)}`,
              ]
                .filter((entry): entry is string => entry !== undefined)
                .join(' · ')}
            </dd>
            {latest.alternatives.length === 0 ? null : (
              <>
                <dt>{t('execution.assessment.alternatives')}</dt>
                <dd>{latest.alternatives.join(', ')}</dd>
              </>
            )}
            {latest.actions.length === 0 ? null : (
              <>
                <dt>{t('execution.assessment.actions')}</dt>
                <dd>{latest.actions.join(', ')}</dd>
              </>
            )}
            {latest.releaseConditions.length === 0 ? null : (
              <>
                <dt>{t('execution.assessment.releases')}</dt>
                <dd>{latest.releaseConditions.join(', ')}</dd>
              </>
            )}
          </>
        )}
      </dl>
      <h5 className="dsh-wf-group-title">{t('execution.triggers')}</h5>
      {assessments.triggers.items.length === 0 ? (
        <p className="dsh-wf-muted">{t('execution.triggers.empty')}</p>
      ) : (
        <div className="dsh-wf-table-wrap">
          <table className="dsh-wf-table" aria-label={t('execution.triggers')}>
            <thead>
              <tr>
                <th scope="col">{t('execution.trigger.id')}</th>
                <th scope="col">{t('execution.trigger.kind')}</th>
                <th scope="col">{t('execution.trigger.observed')}</th>
                <th scope="col">{t('execution.trigger.age')}</th>
                <th scope="col">{t('execution.trigger.due')}</th>
                <th scope="col">{t('execution.trigger.status')}</th>
                <th scope="col">{t('execution.trigger.coveredBy')}</th>
              </tr>
            </thead>
            <tbody>
              {assessments.triggers.items.map((trigger, index) => (
                <tr key={`${trigger.triggerId}:${String(index)}`}>
                  <td>{trigger.triggerId}</td>
                  <td>{trigger.kind}</td>
                  <td>{formatTime(trigger.observedAt ?? undefined, t)}</td>
                  <td>{durationText(trigger.ageMs)}</td>
                  <td>{formatTime(trigger.dueAt ?? undefined, t)}</td>
                  <td>{statusLabel(t, 'execution.trigger.status', trigger.status)}</td>
                  <td>{valueText(trigger.coveredByAssessmentId, t)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <PartitionsSection assessment={latest} t={t} />
    </div>
  )
}

function ObligationsAndDecisions(props: {
  readonly obligations: ExecutionList<LeadObligationView>
  readonly decisions: ExecutionList<PendingDecisionView>
  readonly t: Translate
}): ReactNode {
  const { obligations, decisions, t } = props
  return (
    <>
      <div className="dsh-wf-group" data-section="execution-obligations">
        <h4 className="dsh-wf-group-title">{t('execution.obligations')}</h4>
        {obligations.items.length === 0 ? (
          <p className="dsh-wf-muted">{t('execution.obligations.empty')}</p>
        ) : (
          <ul className="dsh-wf-runs">
            {obligations.items.map((obligation, index) => (
              <li key={`${obligation.id}:${String(index)}`} data-obligation={obligation.id}>
                <span className="dsh-wf-subject">{obligation.action}</span>
                <span className="dsh-wf-chip">
                  {statusLabel(t, 'execution.obligation.state', obligation.state)}
                </span>
                {obligation.overdue ? (
                  <span className="dsh-wf-chip">{t('execution.overdue')}</span>
                ) : null}
                {obligation.reason === undefined ? null : (
                  <span className="dsh-wf-muted">{`${t('execution.obligation.reason')}: ${obligation.reason}`}</span>
                )}
                <span className="dsh-wf-muted">
                  {`${t('execution.obligation.continuation')}: ${
                    obligation.continuationAvailable === true
                      ? t('execution.obligation.available')
                      : obligation.continuationAvailable === false
                        ? t('execution.obligation.unavailable')
                        : t('execution.unknown')
                  }${obligation.continuationReason === undefined ? '' : ` — ${obligation.continuationReason}`}`}
                </span>
                {obligation.recheckCondition === undefined &&
                obligation.recheckAt === undefined ? null : (
                  <span className="dsh-wf-muted">
                    {`${t('execution.obligation.recheck')}: ${
                      obligation.recheckCondition ?? formatTime(obligation.recheckAt, t)
                    }`}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="dsh-wf-group" data-section="execution-decisions">
        <h4 className="dsh-wf-group-title">{t('execution.decisions')}</h4>
        {decisions.items.length === 0 ? (
          <p className="dsh-wf-muted">{t('execution.decisions.empty')}</p>
        ) : (
          <ul className="dsh-wf-runs">
            {decisions.items.map((decision, index) => (
              <li key={`${decision.id}:${String(index)}`}>
                <span className="dsh-wf-subject">{decision.question}</span>
                {decision.overdue ? (
                  <span className="dsh-wf-chip">{t('execution.overdue')}</span>
                ) : null}
                {decision.reason === undefined ? null : (
                  <span className="dsh-wf-muted">{`${t('execution.decision.reason')}: ${decision.reason}`}</span>
                )}
                {decision.ageMs === null ? null : (
                  <span className="dsh-wf-muted">{`${t('execution.decision.waiting')}: ${durationText(decision.ageMs)}`}</span>
                )}
                {decision.releaseCondition === undefined ? null : (
                  <span className="dsh-wf-muted">{`${t('execution.decision.release')}: ${decision.releaseCondition}`}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  )
}

function ReviewsSection(props: {
  readonly reviews: ExecutionList<ReviewStageView>
  readonly t: Translate
}): ReactNode {
  const { reviews, t } = props
  if (reviews.items.length === 0) {
    return (
      <div className="dsh-wf-group" data-section="execution-reviews" data-state="empty">
        <h4 className="dsh-wf-group-title">{t('execution.reviews')}</h4>
        <p className="dsh-wf-muted">{t('execution.reviews.empty')}</p>
      </div>
    )
  }
  return (
    <div className="dsh-wf-group" data-section="execution-reviews">
      <h4 className="dsh-wf-group-title">{t('execution.reviews')}</h4>
      <div className="dsh-wf-table-wrap">
        <table className="dsh-wf-table" aria-label={t('execution.reviews')}>
          <thead>
            <tr>
              <th scope="col">{t('execution.review.unit')}</th>
              <th scope="col">{t('execution.review.stage')}</th>
              <th scope="col">{t('execution.review.admission')}</th>
              <th scope="col">{t('execution.review.activation')}</th>
              <th scope="col">{t('execution.review.retries')}</th>
              <th scope="col">{t('execution.review.verdict')}</th>
            </tr>
          </thead>
          <tbody>
            {reviews.items.map((review, index) => (
              <tr key={`${review.unitId}:${String(index)}`}>
                <td>{review.unitId}</td>
                <td>{review.stage}</td>
                <td>
                  {`${t(`execution.review.${review.admission.status}`)}${
                    review.admission.at === undefined
                      ? ''
                      : ` · ${formatTime(review.admission.at, t)}`
                  }${
                    review.admission.latencyMs === undefined
                      ? ''
                      : ` · ${durationText(review.admission.latencyMs)}`
                  }`}
                </td>
                <td>
                  {`${t(`execution.review.${review.runtimeActivation.status}`)}${
                    review.runtimeActivation.at === undefined
                      ? ''
                      : ` · ${formatTime(review.runtimeActivation.at, t)}`
                  }${
                    review.runtimeActivation.latencyMs === undefined
                      ? ''
                      : ` · ${durationText(review.runtimeActivation.latencyMs)}`
                  }${
                    review.runtimeActivation.reason === undefined
                      ? ''
                      : ` — ${review.runtimeActivation.reason}`
                  }${review.waitingForRuntime ? ` (${t('execution.review.waitingRuntime')})` : ''}`}
                </td>
                <td>{review.retries === null ? t('execution.unknown') : String(review.retries)}</td>
                <td>{valueText(review.verdict, t)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function IntegrationSection(props: {
  readonly integration: ExecutionList<IntegrationActivityView>
  readonly t: Translate
}): ReactNode {
  const { integration, t } = props
  if (integration.items.length === 0) return null
  return (
    <div className="dsh-wf-group" data-section="execution-integration">
      <h4 className="dsh-wf-group-title">{t('execution.integration')}</h4>
      <ul className="dsh-wf-runs">
        {integration.items.map((activity, index) => (
          <li key={`${activity.id}:${String(index)}`}>
            <span className="dsh-wf-subject">{activity.id}</span>
            <span className="dsh-wf-chip">{activity.state}</span>
            {activity.target === undefined ? null : (
              <span className="dsh-wf-muted">{`${t('execution.integration.target')}: ${activity.target}`}</span>
            )}
            {activity.reason === undefined ? null : (
              <span className="dsh-wf-muted">{activity.reason}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

function reviewUsageBucketText(bucket: UsageCauseView, t: Translate): string {
  return [
    `${t('execution.usage.input')}: ${valueText(bucket.inputTokens, t)}`,
    `${t('execution.usage.output')}: ${valueText(bucket.outputTokens, t)}`,
    ...(bucket.unknownUsage ? [t('execution.usage.unknown')] : []),
  ].join(' · ')
}

/** Read-only Session Execution Review projection; never starts or arms a review. */
function SessionReviewsSection(props: {
  readonly reviews: SessionReviewsView
  readonly t: Translate
}): ReactNode {
  const { reviews, t } = props
  const sessions = reviews.sessions.items
  const reviewItems = reviews.reviews.items
  if (sessions.length === 0 && reviewItems.length === 0) return null
  const flagRows = new Map<
    string,
    { readonly flag: SessionReviewRedFlagView; readonly sessionId: string }
  >()
  for (const session of sessions) {
    for (const flag of session.redFlags.items) {
      if (!flagRows.has(flag.id)) flagRows.set(flag.id, { flag, sessionId: session.sessionId })
    }
  }
  for (const review of reviewItems) {
    for (const flag of review.redFlags.items) {
      if (!flagRows.has(flag.id)) flagRows.set(flag.id, { flag, sessionId: review.rootSessionId })
    }
  }
  const flags = [...flagRows.values()]
  const findings = reviewItems.flatMap((review) =>
    review.findings.items.map((finding) => ({ reviewId: review.reviewId, finding })),
  )
  const actions = reviewItems.flatMap((review) =>
    review.actions.items.map((action) => ({ reviewId: review.reviewId, action })),
  )
  const outcomes = reviewItems.flatMap((review) =>
    review.remedyOutcomes.items.map((outcome) => ({ reviewId: review.reviewId, outcome })),
  )
  const obligations = sessions.flatMap((session) =>
    session.obligations.items.map((obligation) => ({ sessionId: session.sessionId, obligation })),
  )
  return (
    <section
      className="dsh-wf-group"
      data-section="session-reviews"
      aria-labelledby="dsh-wf-session-reviews-heading"
    >
      <h4 id="dsh-wf-session-reviews-heading" className="dsh-wf-group-title">
        Session execution reviews
      </h4>
      {sessions.length === 0 ? (
        <p className="dsh-wf-muted">No session execution review state is recorded.</p>
      ) : (
        <table className="dsh-wf-table" aria-label="Session execution review status">
          <thead>
            <tr>
              <th scope="col">Session</th>
              <th scope="col">Role</th>
              <th scope="col">State</th>
              <th scope="col">Review state</th>
              <th scope="col">Active time</th>
              <th scope="col">Next due</th>
              <th scope="col">Red flags</th>
            </tr>
          </thead>
          <tbody>
            {sessions.map((session) => {
              const activeFlags = session.redFlags.items.filter((flag) => flag.active)
              return (
                <tr key={session.sessionId} data-session={session.sessionId}>
                  <td>{session.sessionId}</td>
                  <td>{session.role}</td>
                  <td>{session.status}</td>
                  <td>{`${session.reviewState}${session.due ? ` (${t('execution.overdue')})` : ''}`}</td>
                  <td>{durationText(session.activeMs)}</td>
                  <td>
                    {session.nextDueAt === null
                      ? 'not scheduled'
                      : formatTime(session.nextDueAt ?? undefined, t)}
                  </td>
                  <td>
                    {activeFlags.length === 0
                      ? t('execution.none')
                      : activeFlags.map((flag) => `${flag.severity}: ${flag.subject}`).join('; ')}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {flags.length === 0 ? (
        <p className="dsh-wf-muted">No red flag is recorded.</p>
      ) : (
        <>
          <h5 className="dsh-wf-group-title">Red flags</h5>
          <table className="dsh-wf-table" aria-label="Session execution red flags">
            <thead>
              <tr>
                <th scope="col">Session</th>
                <th scope="col">Severity</th>
                <th scope="col">Flag</th>
                <th scope="col">Subject</th>
                <th scope="col">Summary</th>
                <th scope="col">Evidence</th>
                <th scope="col">State</th>
              </tr>
            </thead>
            <tbody>
              {flags.map(({ flag, sessionId }) => (
                <tr key={flag.id} data-red-flag={flag.id}>
                  <td>{sessionId}</td>
                  <td>{flag.severity}</td>
                  <td>{flag.kind}</td>
                  <td>{flag.subject}</td>
                  <td>{flag.summary}</td>
                  <td>
                    {flag.evidence.length === 0 ? t('execution.none') : flag.evidence.join(', ')}
                  </td>
                  <td>{flag.active ? 'active' : 'resolved'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {reviewItems.length === 0 ? null : (
        <>
          <h5 className="dsh-wf-group-title">Review coverage</h5>
          <table className="dsh-wf-table" aria-label="Session execution review coverage">
            <thead>
              <tr>
                <th scope="col">Review</th>
                <th scope="col">Status</th>
                <th scope="col">Captured</th>
                <th scope="col">Covered obligations</th>
                <th scope="col">Uncovered obligations</th>
              </tr>
            </thead>
            <tbody>
              {reviewItems.map((review) => (
                <tr key={review.reviewId} data-review={review.reviewId}>
                  <td>{review.reviewId}</td>
                  <td>{review.status}</td>
                  <td>{formatTime(review.capturedAt, t)}</td>
                  <td>
                    {review.coveredObligations.length === 0
                      ? t('execution.none')
                      : review.coveredObligations.join(', ')}
                  </td>
                  <td>
                    {review.uncoveredObligations.length === 0
                      ? t('execution.none')
                      : review.uncoveredObligations.join(', ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {obligations.length === 0 ? null : (
        <>
          <h5 className="dsh-wf-group-title">Session obligations</h5>
          <table className="dsh-wf-table" aria-label="Session execution review obligations">
            <thead>
              <tr>
                <th scope="col">Session</th>
                <th scope="col">Obligation</th>
                <th scope="col">State</th>
                <th scope="col">Description</th>
                <th scope="col">Next action</th>
              </tr>
            </thead>
            <tbody>
              {obligations.map(({ sessionId, obligation }) => (
                <tr key={`${sessionId}:${obligation.id}`}>
                  <td>{sessionId}</td>
                  <td>{obligation.id}</td>
                  <td>{obligation.status}</td>
                  <td>{obligation.description}</td>
                  <td>{obligation.nextAction ?? obligation.owner ?? t('execution.none')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {findings.length === 0 ? null : (
        <>
          <h5 className="dsh-wf-group-title">Findings</h5>
          <table className="dsh-wf-table" aria-label="Session execution review findings">
            <thead>
              <tr>
                <th scope="col">Review</th>
                <th scope="col">Severity</th>
                <th scope="col">Finding</th>
                <th scope="col">Description</th>
                <th scope="col">Evidence</th>
                <th scope="col">Suggested action</th>
              </tr>
            </thead>
            <tbody>
              {findings.map(({ reviewId, finding }) => (
                <tr key={`${reviewId}:${finding.id}`} data-finding={finding.id}>
                  <td>{reviewId}</td>
                  <td>{finding.severity}</td>
                  <td>{finding.title}</td>
                  <td>{finding.description}</td>
                  <td>
                    {finding.evidence.length === 0
                      ? t('execution.none')
                      : finding.evidence.join(', ')}
                  </td>
                  <td>{finding.suggestedAction ?? t('execution.none')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {actions.length === 0 ? null : (
        <>
          <h5 className="dsh-wf-group-title">Actions</h5>
          <table className="dsh-wf-table" aria-label="Session execution review actions">
            <thead>
              <tr>
                <th scope="col">Review</th>
                <th scope="col">Action</th>
                <th scope="col">Kind</th>
                <th scope="col">Delivery</th>
                <th scope="col">State</th>
                <th scope="col">Description</th>
                <th scope="col">Expected effect</th>
                <th scope="col">Owner</th>
              </tr>
            </thead>
            <tbody>
              {actions.map(({ reviewId, action }) => (
                <tr key={`${reviewId}:${action.id}`} data-action={action.id}>
                  <td>{reviewId}</td>
                  <td>{action.id}</td>
                  <td>{action.kind}</td>
                  <td>{action.delivery}</td>
                  <td>{action.status}</td>
                  <td>{action.description}</td>
                  <td>{action.expectedEffect ?? action.blockedReason ?? t('execution.none')}</td>
                  <td>{action.owner}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {outcomes.length === 0 ? null : (
        <>
          <h5 className="dsh-wf-group-title">Remedy outcomes</h5>
          <table className="dsh-wf-table" aria-label="Session execution review remedy outcomes">
            <thead>
              <tr>
                <th scope="col">Review</th>
                <th scope="col">Bottleneck</th>
                <th scope="col">Outcome</th>
                <th scope="col">Observed</th>
                <th scope="col">Evidence</th>
              </tr>
            </thead>
            <tbody>
              {outcomes.map(({ reviewId, outcome }) => (
                <tr key={`${reviewId}:${outcome.bottleneckId}:${String(outcome.observedAt)}`}>
                  <td>{reviewId}</td>
                  <td>{outcome.bottleneckId}</td>
                  <td>{outcome.outcome}</td>
                  <td>{formatTime(outcome.observedAt, t)}</td>
                  <td>{outcome.evidence}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {reviewItems.length === 0 ? null : (
        <>
          <h5 className="dsh-wf-group-title">Review usage</h5>
          <table className="dsh-wf-table" aria-label="Session execution review usage">
            <thead>
              <tr>
                <th scope="col">Review</th>
                <th scope="col">{t('execution.usage.timer')}</th>
                <th scope="col">{t('execution.usage.event')}</th>
                <th scope="col">Retries</th>
                <th scope="col">Usage</th>
              </tr>
            </thead>
            <tbody>
              {reviewItems.map((review) => (
                <tr key={review.reviewId} data-review-usage={review.reviewId}>
                  <td>{review.reviewId}</td>
                  <td>{valueText(review.usage.timer.runs, t)}</td>
                  <td>{valueText(review.usage.events.runs, t)}</td>
                  <td>{valueText(review.usage.retries, t)}</td>
                  <td>
                    {`${t('execution.usage.timer')}: ${reviewUsageBucketText(review.usage.timer, t)} · ${t('execution.usage.event')}: ${reviewUsageBucketText(review.usage.events, t)}${review.usage.unknownUsage ? ` · ${t('execution.usage.unknown')}` : ''}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  )
}

/** The bounded read-only execution section of the Workflows overview. */
export function ExecutionPanel(props: {
  readonly execution?: ExecutionProjectionView
  readonly t: Translate
  readonly now?: number
}): ReactNode {
  const { execution, t } = props
  if (execution === undefined) return null
  const headingId = 'dsh-wf-execution-heading'
  if (execution.availability === 'unavailable') {
    return (
      <section
        className="dsh-wf-section"
        data-section="execution"
        data-availability="unavailable"
        aria-labelledby={headingId}
      >
        <h3 id={headingId} className="dsh-wf-heading">
          {t('execution.heading')}
        </h3>
        <p className="dsh-wf-error" role="status">
          {`${t('execution.unavailable')}: ${valueText(execution.reason, t)}`}
        </p>
        <p className="dsh-wf-muted">{t('execution.coverageUnknown')}</p>
      </section>
    )
  }
  const workspace = execution.workspace
  const workspaceHasItems =
    workspace !== undefined &&
    (workspace.leadObligations.items.length > 0 ||
      workspace.decisions.items.length > 0 ||
      workspace.reviews.items.length > 0 ||
      workspace.integration.items.length > 0)
  return (
    <section
      className="dsh-wf-section"
      data-section="execution"
      data-availability="available"
      aria-labelledby={headingId}
    >
      <h3 id={headingId} className="dsh-wf-heading">
        {t('execution.heading')}
      </h3>
      {execution.executions.items.length === 0 ? (
        <p className="dsh-wf-muted" data-state="empty">
          {t('execution.empty')}
        </p>
      ) : (
        execution.executions.items.map((view, index) => (
          <article
            key={`${view.executionId}:${String(index)}`}
            className="dsh-wf-group"
            data-execution={view.executionId}
            aria-labelledby={`dsh-wf-execution-${String(index)}`}
          >
            <h4 id={`dsh-wf-execution-${String(index)}`} className="dsh-wf-subject">
              {`${t('execution.execution')}: ${view.executionId}`}
            </h4>
            <dl className="dsh-wf-facts">
              <dt>{t('execution.state')}</dt>
              <dd>{statusLabel(t, 'execution.executionState', view.state)}</dd>
              <dt>{t('execution.completion')}</dt>
              <dd>
                {`${view.completion} · ${t('execution.parallel')}: ${
                  view.parallel ? t('execution.yes') : t('execution.no')
                }`}
              </dd>
              <dt>{t('execution.scopeRevision')}</dt>
              <dd>
                {`${String(view.scopeRevision)} · ${t('execution.generation')}: ${String(view.generation)} · ${t('execution.cancellationGeneration')}: ${String(view.cancellationGeneration)}`}
              </dd>
            </dl>
            <CoverageSection execution={view} t={t} />
            <CapacitySection execution={view} projection={execution} t={t} />
            <QueueTable execution={view} t={t} />
            <LanesTable execution={view} t={t} />
            <DependenciesAndConstraints execution={view} t={t} />
            <AssessmentsSection execution={view} t={t} />
            <BottlenecksSection execution={view} t={t} />
            <ObligationsAndDecisions
              obligations={view.leadObligations}
              decisions={view.decisions}
              t={t}
            />
            <ReviewsSection reviews={view.reviews} t={t} />
            <IntegrationSection integration={view.integration} t={t} />
          </article>
        ))
      )}
      {execution.sessionReviews === undefined ? null : (
        <SessionReviewsSection reviews={execution.sessionReviews} t={t} />
      )}
      {workspaceHasItems && workspace !== undefined ? (
        <div className="dsh-wf-group" data-section="execution-workspace">
          <h4 className="dsh-wf-group-title">{t('execution.workspaceObservations')}</h4>
          <ObligationsAndDecisions
            obligations={workspace.leadObligations}
            decisions={workspace.decisions}
            t={t}
          />
          <ReviewsSection reviews={workspace.reviews} t={t} />
          <IntegrationSection integration={workspace.integration} t={t} />
        </div>
      ) : null}
      <ForeignPressure execution={execution} t={t} />
    </section>
  )
}
