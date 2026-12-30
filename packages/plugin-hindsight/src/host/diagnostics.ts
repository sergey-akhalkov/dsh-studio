/** Sanitized Hindsight ownership/backup diagnostics and Observability events. */

export type HindsightOwnershipMode = 'normal' | 'emergency' | 'none'
export type HindsightHealthState = 'healthy' | 'starting' | 'unhealthy' | 'problem' | 'unavailable'

export interface HindsightWebhookStatusInput {
  readonly total?: number
  readonly ready?: number
  readonly disabled?: number
  readonly missingReferences?: readonly string[]
  readonly mismatchedReferences?: readonly string[]
  readonly reattached?: readonly string[]
  readonly redactedCount?: number
}

export interface HindsightMergeOutcomeInput {
  readonly status: 'merged' | 'nothing-to-merge' | 'failed' | 'none'
  readonly winnerGenerationId?: string
  readonly loserArchive?: string
  readonly error?: string
}

export interface HindsightDiagnosticsInput {
  readonly writer: {
    readonly nodeId: string
    readonly generation: number
    readonly ownershipMode: HindsightOwnershipMode
  }
  readonly runtime?: {
    readonly version?: string
    readonly apiVersion?: string
  }
  readonly health: HindsightHealthState
  readonly lastCompleteRemoteGeneration?: {
    readonly commit?: string
    readonly generationId?: string
    readonly completedAt?: string | number
  }
  readonly mirror?: {
    readonly commit?: string | null
    readonly inSync: boolean
    readonly lastSyncedAt?: string | number
  }
  readonly unpushed?: {
    readonly count: number
    readonly queuedGenerationIds?: readonly string[]
  }
  readonly remoteOutage?: {
    readonly since?: string | number
    readonly durationMs?: number
  }
  readonly mergeOutcome?: HindsightMergeOutcomeInput
  readonly escalationThresholdMs?: number
  readonly webhooks?: HindsightWebhookStatusInput
  readonly sensitiveValues?: readonly string[]
  readonly now?: number
}

export interface HindsightDiagnosticEvent {
  readonly type: 'hindsight.outage.escalation' | 'hindsight.conflict.merge'
  readonly severity: 'info' | 'warning'
  readonly at: number
  readonly details: Readonly<
    Record<string, string | number | boolean | readonly string[] | undefined>
  >
}

export interface HindsightWebhookStatus {
  readonly total: number
  readonly ready: number
  readonly disabled: number
  readonly missingReferences: readonly string[]
  readonly mismatchedReferences: readonly string[]
  readonly reattached: readonly string[]
  readonly redactedCount: number
}

export interface HindsightDiagnosticsReport {
  readonly writer: {
    readonly nodeId: string
    readonly generation: number
    readonly ownershipMode: HindsightOwnershipMode
  }
  readonly runtime: {
    readonly version?: string
    readonly apiVersion?: string
  }
  readonly health: HindsightHealthState
  readonly lastCompleteRemoteGeneration?: {
    readonly commit?: string
    readonly generationId?: string
    readonly completedAt?: string
    readonly ageMs?: number
  }
  readonly mirror: {
    readonly commit?: string | null
    readonly inSync: boolean
    readonly syncedAt?: string
  }
  readonly unpushed: {
    readonly count: number
    readonly queuedGenerationIds: readonly string[]
  }
  readonly remoteOutage: {
    readonly durationMs: number
    readonly active: boolean
  }
  readonly mergeOutcome: HindsightMergeOutcomeInput
  readonly webhooks: HindsightWebhookStatus
  readonly escalation: {
    readonly thresholdMs: number
    readonly exceeded: boolean
    readonly externalOnly: true
  }
  readonly events: readonly HindsightDiagnosticEvent[]
  readonly notificationsSent: 0
}

export interface HindsightDiagnosticsOptions {
  readonly now?: () => number
  readonly escalationThresholdMs?: number
  readonly sensitiveValues?: () => readonly string[]
  readonly log?: (line: string) => void
  readonly emitEvent?: (event: HindsightDiagnosticEvent) => void
}

const DEFAULT_ESCALATION_THRESHOLD_MS = 10_800_000

function toEpoch(value: string | number | undefined): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function redact(text: string, sensitive: readonly string[]): string {
  let result = text
  for (const value of [...sensitive].sort((left, right) => right.length - left.length)) {
    if (value.trim().length < 4) continue
    if (result.includes(value)) result = result.split(value).join('[REDACTED]')
  }
  return result
}

function pickString(value: unknown, sensitive: readonly string[]): string | undefined {
  if (typeof value !== 'string') return undefined
  return redact(value, sensitive)
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function stringList(value: unknown, sensitive: readonly string[]): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => redact(entry, sensitive))
}

/**
 * Stateful diagnostics collector. It emits Observability events only for
 * external consumption and never sends notifications or echoes secret values.
 */
export class HindsightDiagnostics {
  private readonly options: HindsightDiagnosticsOptions
  private readonly now: () => number
  private escalationEmitted = false
  private reportValue: HindsightDiagnosticsReport | undefined

  constructor(options: HindsightDiagnosticsOptions = {}) {
    this.options = options
    this.now = options.now ?? (() => Date.now())
  }

  report(): HindsightDiagnosticsReport | undefined {
    return this.reportValue
  }

  update(input: HindsightDiagnosticsInput): HindsightDiagnosticsReport {
    const now = input.now ?? this.now()
    const sensitive = [
      ...(input.sensitiveValues ?? []),
      ...(this.options.sensitiveValues?.() ?? []),
    ]
    const generationCompletedAt = input.lastCompleteRemoteGeneration?.completedAt
    const completedAtEpoch = toEpoch(generationCompletedAt)
    const outletSince = toEpoch(input.remoteOutage?.since)
    const durationMs =
      input.remoteOutage?.durationMs !== undefined
        ? nonNegativeNumber(input.remoteOutage.durationMs)
        : outletSince !== undefined
          ? Math.max(0, now - outletSince)
          : 0
    const thresholdMs =
      input.escalationThresholdMs ??
      this.options.escalationThresholdMs ??
      DEFAULT_ESCALATION_THRESHOLD_MS
    const exceeded = durationMs > thresholdMs
    const disabled =
      input.webhooks?.disabled ??
      (input.webhooks?.missingReferences?.length ?? 0) +
        (input.webhooks?.mismatchedReferences?.length ?? 0)
    const total = Math.max(0, Math.trunc(input.webhooks?.total ?? 0))
    const ready = Math.max(
      0,
      Math.min(
        total === 0 ? Math.max(0, Math.trunc(input.webhooks?.ready ?? 0)) : total,
        Math.trunc(input.webhooks?.ready ?? 0),
      ),
    )
    const webhooks: HindsightWebhookStatus = {
      total,
      ready,
      disabled,
      missingReferences: stringList(input.webhooks?.missingReferences, sensitive),
      mismatchedReferences: stringList(input.webhooks?.mismatchedReferences, sensitive),
      reattached: stringList(input.webhooks?.reattached, sensitive),
      redactedCount: Math.max(0, Math.trunc(input.webhooks?.redactedCount ?? 0)),
    }
    const mergeInput = input.mergeOutcome ?? { status: 'none' as const }
    const mergeOutcome: HindsightMergeOutcomeInput = {
      status: mergeInput.status,
      ...(mergeInput.winnerGenerationId === undefined
        ? {}
        : { winnerGenerationId: redact(mergeInput.winnerGenerationId, sensitive) }),
      ...(mergeInput.loserArchive === undefined
        ? {}
        : { loserArchive: redact(mergeInput.loserArchive, sensitive) }),
      ...(mergeInput.error === undefined ? {} : { error: redact(mergeInput.error, sensitive) }),
    }
    const events: HindsightDiagnosticEvent[] = []
    if (exceeded && !this.escalationEmitted) {
      this.escalationEmitted = true
      const event: HindsightDiagnosticEvent = {
        type: 'hindsight.outage.escalation',
        severity: 'warning',
        at: now,
        details: {
          durationMs,
          thresholdMs,
          writerNodeId: input.writer.nodeId,
          ownershipMode: input.writer.ownershipMode,
        },
      }
      events.push(event)
      this.options.log?.(
        `hindsight diagnostics: remote outage ${durationMs} ms exceeds escalation threshold ${thresholdMs} ms`,
      )
    } else if (!exceeded) {
      this.escalationEmitted = false
    }
    if (mergeOutcome.status === 'merged' || mergeOutcome.status === 'failed') {
      const event: HindsightDiagnosticEvent = {
        type: 'hindsight.conflict.merge',
        severity: mergeOutcome.status === 'failed' ? 'warning' : 'info',
        at: now,
        details: {
          status: mergeOutcome.status,
          ...(mergeOutcome.winnerGenerationId === undefined
            ? {}
            : { winnerGenerationId: mergeOutcome.winnerGenerationId }),
          ...(mergeOutcome.loserArchive === undefined
            ? {}
            : { loserArchive: mergeOutcome.loserArchive }),
          ...(mergeOutcome.error === undefined ? {} : { error: mergeOutcome.error }),
        },
      }
      events.push(event)
    }
    const report: HindsightDiagnosticsReport = {
      writer: {
        nodeId: redact(input.writer.nodeId, sensitive),
        generation: Math.max(0, Math.trunc(input.writer.generation)),
        ownershipMode: input.writer.ownershipMode,
      },
      runtime: {
        ...(input.runtime?.version === undefined
          ? {}
          : { version: redact(input.runtime.version, sensitive) }),
        ...(input.runtime?.apiVersion === undefined
          ? {}
          : { apiVersion: redact(input.runtime.apiVersion, sensitive) }),
      },
      health: input.health,
      ...(input.lastCompleteRemoteGeneration === undefined
        ? {}
        : {
            lastCompleteRemoteGeneration: {
              ...(input.lastCompleteRemoteGeneration.commit === undefined
                ? {}
                : {
                    commit: redact(input.lastCompleteRemoteGeneration.commit, sensitive),
                  }),
              ...(input.lastCompleteRemoteGeneration.generationId === undefined
                ? {}
                : {
                    generationId: redact(
                      input.lastCompleteRemoteGeneration.generationId,
                      sensitive,
                    ),
                  }),
              ...(typeof generationCompletedAt === 'string'
                ? { completedAt: redact(generationCompletedAt, sensitive) }
                : generationCompletedAt === undefined
                  ? {}
                  : { completedAt: new Date(completedAtEpoch ?? now).toISOString() }),
              ...(completedAtEpoch === undefined
                ? {}
                : { ageMs: Math.max(0, now - completedAtEpoch) }),
            },
          }),
      mirror: {
        ...(input.mirror?.commit === undefined ? {} : { commit: input.mirror.commit }),
        ...(input.mirror?.commit === null ? { commit: null } : {}),
        inSync: input.mirror?.inSync === true,
        ...(input.mirror?.lastSyncedAt === undefined
          ? {}
          : {
              syncedAt:
                typeof input.mirror.lastSyncedAt === 'string'
                  ? redact(input.mirror.lastSyncedAt, sensitive)
                  : new Date(input.mirror.lastSyncedAt).toISOString(),
            }),
      },
      unpushed: {
        count: Math.max(0, Math.trunc(input.unpushed?.count ?? 0)),
        queuedGenerationIds: stringList(input.unpushed?.queuedGenerationIds, sensitive),
      },
      remoteOutage: {
        durationMs,
        active: durationMs > 0 || input.remoteOutage !== undefined,
      },
      mergeOutcome,
      webhooks,
      escalation: {
        thresholdMs,
        exceeded,
        externalOnly: true,
      },
      events,
      notificationsSent: 0,
    }
    this.reportValue = report
    for (const event of events) this.options.emitEvent?.(event)
    return report
  }
}

/** Pure one-shot helper for simple Host status consumers. */
export function buildHindsightDiagnostics(
  input: HindsightDiagnosticsInput,
  options: HindsightDiagnosticsOptions = {},
): HindsightDiagnosticsReport {
  return new HindsightDiagnostics({
    ...options,
    now: () => input.now ?? options.now?.() ?? Date.now(),
  }).update(input)
}

/** Convert a cluster settings snapshot into value-free webhook status fields. */
export function webhookStatusFromSnapshot(snapshot: {
  readonly webhookDiagnostics: readonly {
    readonly deliveryRef: string
    readonly status: string
  }[]
  readonly webhookDeliveries: readonly unknown[]
}): HindsightWebhookStatusInput {
  const missing = snapshot.webhookDiagnostics
    .filter((entry) => entry.status === 'missing-reference')
    .map((entry) => entry.deliveryRef)
  const mismatched = snapshot.webhookDiagnostics
    .filter((entry) => entry.status === 'mismatched-reference' || entry.status === 'invalid')
    .map((entry) => entry.deliveryRef)
  const ready = snapshot.webhookDiagnostics.filter((entry) => entry.status === 'ready')
  return {
    total: snapshot.webhookDiagnostics.length,
    ready: ready.length,
    disabled: missing.length + mismatched.length,
    missingReferences: missing,
    mismatchedReferences: mismatched,
    reattached: ready.map((entry) => entry.deliveryRef),
    redactedCount: snapshot.webhookDeliveries.length,
  }
}

export function pickStringOrUndefined(
  value: unknown,
  sensitive: readonly string[] = [],
): string | undefined {
  return pickString(value, sensitive)
}
