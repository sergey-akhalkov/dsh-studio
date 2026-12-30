/** Host status client: relative GET route plus strict payload decoding. */

export const STATUS_PATH = 'api/plugins/dsh-studio-dependencies/status'

export type PlacementStatus = 'configured' | 'unconfigured' | 'unknown'
export type PlacementMode = 'cluster' | 'standalone' | 'blocked'
export type DependenciesFrequency = 'weekly' | 'biweekly' | 'monthly'
export type EscalationStatus = 'pending' | 'published' | 'blocked' | 'dismissed'

export interface DependenciesPlacement {
  readonly status: PlacementStatus
  readonly mode: PlacementMode
  readonly previouslyConfigured: boolean
  readonly confirmationRequired: boolean
  readonly confirmationId: string | null
  readonly providerAvailable: boolean
  readonly reason: string | null
}

export interface DependenciesRepository {
  readonly id: string
  readonly workspaceId: string
  readonly title: string
  readonly path: string
  readonly isGit: boolean
  readonly selected: boolean
}

export interface DependenciesEscalation {
  readonly key: string
  readonly occurrenceAt: string
  readonly repository: string
  readonly cause: string
  readonly status: EscalationStatus
  readonly url: string | null
}

export interface DependenciesStatusPayload {
  readonly placement: DependenciesPlacement
  readonly frequency: DependenciesFrequency
  readonly nextRunAt: string | null
  readonly repositories: readonly DependenciesRepository[]
  readonly escalations: readonly DependenciesEscalation[]
}

export interface StatusResponse {
  readonly ok: boolean
  readonly status: number
  json(): Promise<unknown>
}

export type StatusRequester = (
  input: string,
  init: { readonly headers: { readonly accept: string } },
) => Promise<StatusResponse>

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Invalid dependencies status: ${label} must be an object.`)
  }
  return value as Record<string, unknown>
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Invalid dependencies status: ${label} must be a string.`)
  }
  return value
}

function nullableText(value: unknown, label: string): string | null {
  return value === null ? null : text(value, label)
}

function flag(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`Invalid dependencies status: ${label} must be a boolean.`)
  }
  return value
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new Error(`Invalid dependencies status: ${label} has an unsupported value.`)
  }
  return value as T
}

const PLACEMENT_STATUSES = ['configured', 'unconfigured', 'unknown'] as const
const PLACEMENT_MODES = ['cluster', 'standalone', 'blocked'] as const
const FREQUENCY_VALUES = ['weekly', 'biweekly', 'monthly'] as const
const ESCALATION_STATUSES = ['pending', 'published', 'blocked', 'dismissed'] as const

function decodePlacement(value: unknown): DependenciesPlacement {
  const placement = record(value, 'placement')
  return {
    status: oneOf(placement.status, PLACEMENT_STATUSES, 'placement.status'),
    mode: oneOf(placement.mode, PLACEMENT_MODES, 'placement.mode'),
    previouslyConfigured: flag(placement.previouslyConfigured, 'placement.previouslyConfigured'),
    confirmationRequired: flag(placement.confirmationRequired, 'placement.confirmationRequired'),
    confirmationId: nullableText(placement.confirmationId, 'placement.confirmationId'),
    providerAvailable: flag(placement.providerAvailable, 'placement.providerAvailable'),
    reason: nullableText(placement.reason, 'placement.reason'),
  }
}

function decodeRepository(value: unknown, index: number): DependenciesRepository {
  const prefix = `repositories[${String(index)}]`
  const repository = record(value, prefix)
  return {
    id: text(repository.id, `${prefix}.id`),
    workspaceId: text(repository.workspaceId, `${prefix}.workspaceId`),
    title: text(repository.title, `${prefix}.title`),
    path: text(repository.path, `${prefix}.path`),
    isGit: flag(repository.isGit, `${prefix}.isGit`),
    selected: flag(repository.selected, `${prefix}.selected`),
  }
}

function decodeEscalation(value: unknown, index: number): DependenciesEscalation {
  const prefix = `escalations[${String(index)}]`
  const escalation = record(value, prefix)
  return {
    key: text(escalation.key, `${prefix}.key`),
    occurrenceAt: text(escalation.occurrenceAt, `${prefix}.occurrenceAt`),
    repository: text(escalation.repository, `${prefix}.repository`),
    cause: text(escalation.cause, `${prefix}.cause`),
    status: oneOf(escalation.status, ESCALATION_STATUSES, `${prefix}.status`),
    url: nullableText(escalation.url, `${prefix}.url`),
  }
}

export function decodeStatusPayload(value: unknown): DependenciesStatusPayload {
  const payload = record(value, 'payload')
  if (!Array.isArray(payload.repositories)) {
    throw new Error('Invalid dependencies status: repositories must be an array.')
  }
  if (!Array.isArray(payload.escalations)) {
    throw new Error('Invalid dependencies status: escalations must be an array.')
  }
  return {
    placement: decodePlacement(payload.placement),
    frequency: oneOf(payload.frequency, FREQUENCY_VALUES, 'frequency'),
    nextRunAt: nullableText(payload.nextRunAt, 'nextRunAt'),
    repositories: payload.repositories.map(decodeRepository),
    escalations: payload.escalations.map(decodeEscalation),
  }
}

export async function fetchStatus(
  requester: StatusRequester = fetch,
): Promise<DependenciesStatusPayload> {
  const response = await requester(STATUS_PATH, { headers: { accept: 'application/json' } })
  if (!response.ok) {
    throw new Error(`Dependencies status request failed (HTTP ${String(response.status)}).`)
  }
  return decodeStatusPayload(await response.json())
}
