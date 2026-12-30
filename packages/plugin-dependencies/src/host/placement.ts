import type { ClusterSetupStatus } from '@dsh-studio/mesh-core'

export type PlacementStatusValue = 'configured' | 'unconfigured' | 'unknown'
export type PlacementMode = 'cluster' | 'standalone' | 'blocked'

export interface PlacementSnapshot {
  readonly status: PlacementStatusValue
  readonly mode: PlacementMode
  readonly previouslyConfigured: boolean
  readonly confirmationRequired: boolean
  readonly confirmationId: string | null
  readonly providerAvailable: boolean
  readonly reason: string | null
}

export const PLACEMENT_REASONS = {
  providerUnavailable: 'automation placement service is unavailable while a cluster is configured',
  unknown: 'cluster setup status is unknown',
  removedConfirmation: 'cluster setup was removed; confirm standalone mode for this removal',
} as const

export function placementServiceAvailable(service: unknown): boolean {
  if (typeof service !== 'object' || service === null) return false
  const candidate = service as Record<string, unknown>
  return (
    typeof candidate.createLeaderTask === 'function' &&
    typeof candidate.leadershipSnapshot === 'function'
  )
}

export interface LeadershipSnapshot {
  readonly activeLeader: boolean
  readonly quorum?: boolean
  readonly leaderNodeId?: string | null
  readonly term?: number
  readonly epoch?: number | null
}

export type SuppressionCause =
  | 'non-leader-active-leader'
  | 'no-active-leader'
  | 'no-quorum'
  | 'unknown'

export interface PlacementObservation {
  readonly id: string
  readonly taskId: string
  readonly messageId?: string
  readonly occurrenceAt?: string
  readonly cause: SuppressionCause
  readonly leadership: LeadershipSnapshot
  readonly recordedAt: string
}

export function decidePlacement(
  status: ClusterSetupStatus,
  providerAvailable: boolean,
  standaloneConfirmedFor: string | undefined,
): PlacementSnapshot {
  if (status.status === 'configured') {
    if (!providerAvailable) {
      return {
        status: 'configured',
        mode: 'blocked',
        previouslyConfigured: status.previouslyConfigured,
        confirmationRequired: false,
        confirmationId: null,
        providerAvailable: false,
        reason: PLACEMENT_REASONS.providerUnavailable,
      }
    }
    return {
      status: 'configured',
      mode: 'cluster',
      previouslyConfigured: status.previouslyConfigured,
      confirmationRequired: false,
      confirmationId: null,
      providerAvailable: true,
      reason: null,
    }
  }
  if (status.status === 'unknown') {
    const reason =
      status.reason !== undefined && status.reason.trim() !== ''
        ? status.reason
        : PLACEMENT_REASONS.unknown
    return {
      status: 'unknown',
      mode: 'blocked',
      previouslyConfigured: status.previouslyConfigured,
      confirmationRequired: false,
      confirmationId: null,
      providerAvailable,
      reason,
    }
  }
  if (status.previouslyConfigured) {
    const removalId = status.removalId ?? null
    const confirmed = removalId !== null && standaloneConfirmedFor === removalId
    if (confirmed) {
      return {
        status: 'unconfigured',
        mode: 'standalone',
        previouslyConfigured: true,
        confirmationRequired: false,
        confirmationId: null,
        providerAvailable,
        reason: null,
      }
    }
    return {
      status: 'unconfigured',
      mode: 'blocked',
      previouslyConfigured: true,
      confirmationRequired: true,
      confirmationId: removalId,
      providerAvailable,
      reason: PLACEMENT_REASONS.removedConfirmation,
    }
  }
  return {
    status: 'unconfigured',
    mode: 'standalone',
    previouslyConfigured: false,
    confirmationRequired: false,
    confirmationId: null,
    providerAvailable,
    reason: null,
  }
}
