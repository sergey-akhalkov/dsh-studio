import type { ReleasePhase, ReleaseState } from './release-state.js'

/**
 * The release monitor's read-only decision.
 *
 * An explicit failure, a blocked or incompatible decision, or a publication
 * left pending for two hours escalates once; a transient in-progress release
 * stays under observation; terminal outcomes create no incident. The monitor
 * never prepares, builds, pushes, merges, or initiates a release.
 */

/** The two-hour pending threshold from design D9. */
export const RELEASE_PENDING_THRESHOLD_MS = 2 * 60 * 60 * 1000

export type ReleaseMonitorAction = 'escalate' | 'observe' | 'none'

export interface ReleaseMonitorDecision {
  readonly decision: ReleaseMonitorAction
  readonly reason: string
}

const UNFINISHED: ReadonlySet<ReleasePhase> = new Set<ReleasePhase>([
  'planned',
  'prepared',
  'push_pending',
  'ci_pending',
  'published',
  'closing_issues',
])

/** Whether a release phase is still in progress. */
export function isUnfinishedReleasePhase(phase: ReleasePhase): boolean {
  return UNFINISHED.has(phase)
}

/** Decide whether one persisted release state needs an owner incident. */
export function releaseMonitorDecision(
  state: ReleaseState,
  now: number = Date.now(),
): ReleaseMonitorDecision {
  if (state.phase === 'completed' || state.phase === 'no_changes' || state.phase === 'deferred') {
    return { decision: 'none', reason: `the release concluded as ${state.phase}` }
  }
  if (state.phase === 'failed') {
    return {
      decision: 'escalate',
      reason: `the release failed${state.lastErrorStage === undefined ? '' : ` at ${state.lastErrorStage}`}; owner recovery is needed`,
    }
  }
  if (state.phase === 'blocked') {
    return {
      decision: 'escalate',
      reason: `the release is blocked${state.lastError === undefined ? '' : `: ${state.lastError}`}`,
    }
  }
  const publicationPhases: ReadonlySet<ReleasePhase> = new Set<ReleasePhase>([
    'push_pending',
    'ci_pending',
    'published',
    'closing_issues',
  ])
  const since = Date.parse(
    publicationPhases.has(state.phase) && state.timestamps.pushedAt !== undefined
      ? state.timestamps.pushedAt
      : state.timestamps.phaseChangedAt || state.timestamps.updatedAt,
  )
  const elapsed = Number.isNaN(since) ? 0 : now - since
  if (elapsed >= RELEASE_PENDING_THRESHOLD_MS) {
    return {
      decision: 'escalate',
      reason: `the release stayed ${state.phase} for more than two hours (${Math.floor(elapsed / 60000)} minutes)`,
    }
  }
  return {
    decision: 'observe',
    reason: `the release is ${state.phase} and remains under observation`,
  }
}
