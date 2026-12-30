/** Sanitized Hindsight ownership/backup diagnostics and Observability events. */
const DEFAULT_ESCALATION_THRESHOLD_MS = 10_800_000;
function toEpoch(value) {
    if (typeof value === 'number' && Number.isFinite(value))
        return value;
    if (typeof value === 'string') {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed))
            return parsed;
    }
    return undefined;
}
function redact(text, sensitive) {
    let result = text;
    for (const value of [...sensitive].sort((left, right) => right.length - left.length)) {
        if (value.trim().length < 4)
            continue;
        if (result.includes(value))
            result = result.split(value).join('[REDACTED]');
    }
    return result;
}
function pickString(value, sensitive) {
    if (typeof value !== 'string')
        return undefined;
    return redact(value, sensitive);
}
function nonNegativeNumber(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}
function stringList(value, sensitive) {
    if (!Array.isArray(value))
        return [];
    return value
        .filter((entry) => typeof entry === 'string')
        .map((entry) => redact(entry, sensitive));
}
/**
 * Stateful diagnostics collector. It emits Observability events only for
 * external consumption and never sends notifications or echoes secret values.
 */
export class HindsightDiagnostics {
    options;
    now;
    escalationEmitted = false;
    reportValue;
    constructor(options = {}) {
        this.options = options;
        this.now = options.now ?? (() => Date.now());
    }
    report() {
        return this.reportValue;
    }
    update(input) {
        const now = input.now ?? this.now();
        const sensitive = [
            ...(input.sensitiveValues ?? []),
            ...(this.options.sensitiveValues?.() ?? []),
        ];
        const generationCompletedAt = input.lastCompleteRemoteGeneration?.completedAt;
        const completedAtEpoch = toEpoch(generationCompletedAt);
        const outletSince = toEpoch(input.remoteOutage?.since);
        const durationMs = input.remoteOutage?.durationMs !== undefined
            ? nonNegativeNumber(input.remoteOutage.durationMs)
            : outletSince !== undefined
                ? Math.max(0, now - outletSince)
                : 0;
        const thresholdMs = input.escalationThresholdMs ??
            this.options.escalationThresholdMs ??
            DEFAULT_ESCALATION_THRESHOLD_MS;
        const exceeded = durationMs > thresholdMs;
        const disabled = input.webhooks?.disabled ??
            (input.webhooks?.missingReferences?.length ?? 0) +
                (input.webhooks?.mismatchedReferences?.length ?? 0);
        const total = Math.max(0, Math.trunc(input.webhooks?.total ?? 0));
        const ready = Math.max(0, Math.min(total === 0 ? Math.max(0, Math.trunc(input.webhooks?.ready ?? 0)) : total, Math.trunc(input.webhooks?.ready ?? 0)));
        const webhooks = {
            total,
            ready,
            disabled,
            missingReferences: stringList(input.webhooks?.missingReferences, sensitive),
            mismatchedReferences: stringList(input.webhooks?.mismatchedReferences, sensitive),
            reattached: stringList(input.webhooks?.reattached, sensitive),
            redactedCount: Math.max(0, Math.trunc(input.webhooks?.redactedCount ?? 0)),
        };
        const mergeInput = input.mergeOutcome ?? { status: 'none' };
        const mergeOutcome = {
            status: mergeInput.status,
            ...(mergeInput.winnerGenerationId === undefined
                ? {}
                : { winnerGenerationId: redact(mergeInput.winnerGenerationId, sensitive) }),
            ...(mergeInput.loserArchive === undefined
                ? {}
                : { loserArchive: redact(mergeInput.loserArchive, sensitive) }),
            ...(mergeInput.error === undefined ? {} : { error: redact(mergeInput.error, sensitive) }),
        };
        const events = [];
        if (exceeded && !this.escalationEmitted) {
            this.escalationEmitted = true;
            const event = {
                type: 'hindsight.outage.escalation',
                severity: 'warning',
                at: now,
                details: {
                    durationMs,
                    thresholdMs,
                    writerNodeId: input.writer.nodeId,
                    ownershipMode: input.writer.ownershipMode,
                },
            };
            events.push(event);
            this.options.log?.(`hindsight diagnostics: remote outage ${durationMs} ms exceeds escalation threshold ${thresholdMs} ms`);
        }
        else if (!exceeded) {
            this.escalationEmitted = false;
        }
        if (mergeOutcome.status === 'merged' || mergeOutcome.status === 'failed') {
            const event = {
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
            };
            events.push(event);
        }
        const report = {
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
                                generationId: redact(input.lastCompleteRemoteGeneration.generationId, sensitive),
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
                        syncedAt: typeof input.mirror.lastSyncedAt === 'string'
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
        };
        this.reportValue = report;
        for (const event of events)
            this.options.emitEvent?.(event);
        return report;
    }
}
/** Pure one-shot helper for simple Host status consumers. */
export function buildHindsightDiagnostics(input, options = {}) {
    return new HindsightDiagnostics({
        ...options,
        now: () => input.now ?? options.now?.() ?? Date.now(),
    }).update(input);
}
/** Convert a cluster settings snapshot into value-free webhook status fields. */
export function webhookStatusFromSnapshot(snapshot) {
    const missing = snapshot.webhookDiagnostics
        .filter((entry) => entry.status === 'missing-reference')
        .map((entry) => entry.deliveryRef);
    const mismatched = snapshot.webhookDiagnostics
        .filter((entry) => entry.status === 'mismatched-reference' || entry.status === 'invalid')
        .map((entry) => entry.deliveryRef);
    const ready = snapshot.webhookDiagnostics.filter((entry) => entry.status === 'ready');
    return {
        total: snapshot.webhookDiagnostics.length,
        ready: ready.length,
        disabled: missing.length + mismatched.length,
        missingReferences: missing,
        mismatchedReferences: mismatched,
        reattached: ready.map((entry) => entry.deliveryRef),
        redactedCount: snapshot.webhookDeliveries.length,
    };
}
export function pickStringOrUndefined(value, sensitive = []) {
    return pickString(value, sensitive);
}
