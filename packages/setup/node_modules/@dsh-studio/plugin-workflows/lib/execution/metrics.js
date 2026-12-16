/**
 * Delivery measurements (D15). Every duration is recorded by phase, every
 * assessment is charged once to timer or event work, missing usage stays
 * visible as unknown, and avoidable idle capacity is counted only while
 * compatible authorized work is ready and capacity is usable.
 */
const PHASES = [
    'decision',
    'preparation',
    'provider_startup',
    'assessment',
    'review_admission',
    'review_startup',
    'lead_return',
    'integration_wait',
    'discovery',
    'delivery',
];
function emptyBucket() {
    return {
        assessments: 0,
        attempts: 0,
        retries: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        unknownUsageAssessments: 0,
        routes: {},
    };
}
function addRoute(routes, route) {
    routes[route] = (routes[route] ?? 0) + 1;
}
function finiteToken(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}
function summarize(durations) {
    if (durations.length === 0) {
        return { count: 0, minMs: null, maxMs: null, meanMs: null, p95Ms: null, totalMs: 0 };
    }
    const sorted = [...durations].sort((left, right) => left - right);
    const total = sorted.reduce((sum, value) => sum + value, 0);
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
    return {
        count: sorted.length,
        minMs: sorted[0],
        maxMs: sorted[sorted.length - 1],
        meanMs: total / sorted.length,
        p95Ms: sorted[index],
        totalMs: total,
    };
}
/**
 * Avoidable slot-seconds: compatible unused writing slots multiplied by time
 * while additional authorized ready work can use them. A genuine dependency
 * wait has no ready work and a verified capacity wait has no usable slot, so
 * both contribute zero.
 */
export function avoidableSlotSeconds(durationMs, unusedCompatibleSlots, additionalAuthorizedReadyWork) {
    if (!Number.isFinite(durationMs) || durationMs <= 0)
        return 0;
    if (!Number.isFinite(unusedCompatibleSlots) || unusedCompatibleSlots <= 0)
        return 0;
    if (!Number.isFinite(additionalAuthorizedReadyWork) || additionalAuthorizedReadyWork <= 0)
        return 0;
    return (Math.min(unusedCompatibleSlots, additionalAuthorizedReadyWork) * durationMs) / 1000;
}
/**
 * Measure a run's overlap drift: active time from the first writer overlap to
 * the first drop to at most one writer while independent work remains runnable,
 * then the time until overlap is restored. Runs that never drift are reported
 * separately.
 */
export function measureDrift(samples) {
    const ordered = samples
        .filter((sample) => Number.isFinite(sample.at) &&
        Number.isFinite(sample.activeWriters) &&
        Number.isFinite(sample.independentRunnable))
        .slice()
        .sort((left, right) => left.at - right.at);
    if (ordered.length === 0) {
        return {
            overlapped: false,
            driftDetected: false,
            driftMs: null,
            restoredOverlapMs: null,
            overlapStartedAt: null,
            driftStartedAt: null,
            restoredAt: null,
            activeOverlapMs: 0,
        };
    }
    const overlapIndex = ordered.findIndex((sample) => sample.activeWriters >= 2);
    const overlapStartedAt = overlapIndex >= 0 ? ordered[overlapIndex].at : null;
    const lastAt = ordered[ordered.length - 1].at;
    if (overlapStartedAt === null || overlapIndex < 0) {
        return {
            overlapped: false,
            driftDetected: false,
            driftMs: null,
            restoredOverlapMs: null,
            overlapStartedAt: null,
            driftStartedAt: null,
            restoredAt: null,
            activeOverlapMs: 0,
        };
    }
    const driftIndex = ordered.findIndex((sample, index) => index > overlapIndex && sample.activeWriters <= 1 && sample.independentRunnable > 0);
    if (driftIndex < 0) {
        return {
            overlapped: true,
            driftDetected: false,
            driftMs: null,
            restoredOverlapMs: null,
            overlapStartedAt,
            driftStartedAt: null,
            restoredAt: null,
            activeOverlapMs: Math.max(0, lastAt - overlapStartedAt),
        };
    }
    const driftStartedAt = ordered[driftIndex].at;
    const restoreIndex = ordered.findIndex((sample, index) => index > driftIndex && sample.activeWriters >= 2);
    const restoredAt = restoreIndex >= 0 ? ordered[restoreIndex].at : null;
    return {
        overlapped: true,
        driftDetected: true,
        driftMs: Math.max(0, driftStartedAt - overlapStartedAt),
        restoredOverlapMs: restoredAt === null ? null : Math.max(0, restoredAt - driftStartedAt),
        overlapStartedAt,
        driftStartedAt,
        restoredAt,
        activeOverlapMs: Math.max(0, driftStartedAt - overlapStartedAt),
    };
}
/** Accumulates delivery measurements without double-charging repeated ids. */
export class ExecutionMetrics {
    usageByExecution = new Map();
    durationSamples = new Map();
    seenAssessments = new Set();
    seenTriggerIds = new Set();
    seenIdleIds = new Set();
    seenSplits = new Set();
    seenDriftRuns = new Map();
    buckets = { timer: emptyBucket(), events: emptyBucket() };
    byCause = new Map();
    routes = {};
    usefulSplitsByCause = new Map();
    tokensByCause = new Map();
    unknownUsageByCause = new Set();
    triggerCounts = { timer: 0, event: 0 };
    mixedCaptures = 0;
    assessmentLatencies = [];
    examined = 0;
    outstanding = 0;
    attempts = 0;
    retries = 0;
    inputTokens = 0;
    outputTokens = 0;
    unknownUsageAssessments = 0;
    proposedSplits = 0;
    usefulSplits = 0;
    avoidableSlotSecondsTotal = 0;
    idleIntervals = 0;
    overhead = {};
    delivery;
    recordDuration(phase, input) {
        const duration = input.to - input.from;
        if (!Number.isFinite(duration) || duration < 0)
            return false;
        const key = input.id ?? `${phase}:${input.from}:${input.to}`;
        const samples = this.durationSamples.get(phase) ?? new Map();
        if (samples.has(key))
            return false;
        samples.set(key, duration);
        this.durationSamples.set(phase, samples);
        return true;
    }
    recordIdleInterval(input) {
        if (this.seenIdleIds.has(input.id))
            return 0;
        if (!Number.isFinite(input.from) || !Number.isFinite(input.to) || input.to <= input.from)
            return 0;
        const seconds = avoidableSlotSeconds(input.to - input.from, input.unusedCompatibleSlots, input.additionalAuthorizedReadyWork);
        this.seenIdleIds.add(input.id);
        this.avoidableSlotSecondsTotal += seconds;
        this.idleIntervals += 1;
        return seconds;
    }
    recordAssessment(input) {
        if (this.seenAssessments.has(input.assessmentId))
            return false;
        this.seenAssessments.add(input.assessmentId);
        const timerTriggers = input.triggers.filter((trigger) => trigger.kind === 'progress_expiry');
        const eventTriggers = input.triggers.filter((trigger) => trigger.kind !== 'progress_expiry');
        let freshTimer = 0;
        let freshEvent = 0;
        for (const trigger of input.triggers) {
            if (this.seenTriggerIds.has(trigger.triggerId))
                continue;
            this.seenTriggerIds.add(trigger.triggerId);
            if (trigger.kind === 'progress_expiry')
                freshTimer += 1;
            else
                freshEvent += 1;
        }
        this.triggerCounts = {
            timer: this.triggerCounts.timer + freshTimer,
            event: this.triggerCounts.event + freshEvent,
        };
        const mixed = timerTriggers.length > 0 && eventTriggers.length > 0;
        if (mixed)
            this.mixedCaptures += 1;
        const bucketName = eventTriggers.length > 0 ? 'events' : 'timer';
        const bucket = this.buckets[bucketName];
        const causeName = input.cause ?? 'unspecified';
        const causeBucket = this.byCause.get(causeName) ?? emptyBucket();
        this.byCause.set(causeName, causeBucket);
        let attempts = Math.max(1, input.attempts ?? input.usage?.length ?? 1);
        let retryCount = input.retries ??
            input.usage?.filter((attempt) => attempt.retry === true).length ??
            Math.max(0, attempts - 1);
        let attemptInput = 0;
        let attemptOutput = 0;
        let unknown = false;
        if (input.usage !== undefined) {
            const seenAttempts = new Set();
            const usage = input.usage.filter((attempt) => {
                if (typeof attempt.attempt !== 'number' || !Number.isFinite(attempt.attempt))
                    return true;
                if (seenAttempts.has(attempt.attempt))
                    return false;
                seenAttempts.add(attempt.attempt);
                return true;
            });
            attempts = Math.max(1, input.attempts ?? usage.length);
            retryCount = input.retries ?? usage.filter((attempt) => attempt.retry === true).length;
            if (usage.length < attempts)
                unknown = true;
            for (const attempt of usage) {
                const inputTokens = finiteToken(attempt.inputTokens);
                const outputTokens = finiteToken(attempt.outputTokens);
                if (inputTokens === undefined || outputTokens === undefined) {
                    unknown = true;
                    continue;
                }
                attemptInput += inputTokens;
                attemptOutput += outputTokens;
            }
        }
        else {
            attempts = Math.max(1, input.attempts ?? 1);
            retryCount = input.retries ?? Math.max(0, attempts - 1);
            const inputValue = finiteToken(input.inputTokens);
            const outputValue = finiteToken(input.outputTokens);
            if (inputValue === undefined || outputValue === undefined)
                unknown = true;
            else {
                attemptInput = inputValue;
                attemptOutput = outputValue;
            }
        }
        const inputTokens = attemptInput;
        const outputTokens = attemptOutput;
        const totalTokens = inputTokens + outputTokens;
        const addCost = (target) => {
            target.assessments += 1;
            target.attempts += attempts;
            target.retries += retryCount;
            target.inputTokens += inputTokens;
            target.outputTokens += outputTokens;
            target.totalTokens += totalTokens;
            if (unknown)
                target.unknownUsageAssessments += 1;
            addRoute(target.routes, input.route);
        };
        addCost(bucket);
        addCost(causeBucket);
        if (input.executionId !== undefined && input.executionId !== '') {
            const perExecution = this.usageByExecution.get(input.executionId) ?? {
                timer: emptyBucket(),
                events: emptyBucket(),
            };
            addCost(perExecution[bucketName]);
            this.usageByExecution.set(input.executionId, perExecution);
        }
        addRoute(this.routes, input.route);
        this.attempts += attempts;
        this.retries += retryCount;
        this.inputTokens += inputTokens;
        this.outputTokens += outputTokens;
        if (unknown)
            this.unknownUsageAssessments += 1;
        this.tokensByCause.set(causeName, (this.tokensByCause.get(causeName) ?? 0) + totalTokens);
        if (unknown)
            this.unknownUsageByCause.add(causeName);
        if (input.validated !== false) {
            this.examined += Math.max(0, input.examined);
            this.outstanding += Math.max(0, input.outstanding);
            if (input.triggers.length > 0) {
                const oldest = Math.min(...input.triggers.map((trigger) => trigger.observedAt));
                const latency = input.validatedAt - oldest;
                if (Number.isFinite(latency) && latency >= 0)
                    this.assessmentLatencies.push(latency);
            }
        }
        for (const split of input.splits ?? []) {
            if (split.id !== '') {
                if (this.seenSplits.has(split.id))
                    continue;
                this.seenSplits.add(split.id);
            }
            this.proposedSplits += 1;
            if (!split.validated || !split.reachedOverlappingExecution)
                continue;
            this.usefulSplits += 1;
            const splitCause = split.cause ?? causeName;
            this.usefulSplitsByCause.set(splitCause, (this.usefulSplitsByCause.get(splitCause) ?? 0) + 1);
        }
        return true;
    }
    recordDrift(runId, samples) {
        const existing = this.seenDriftRuns.get(runId);
        if (existing !== undefined)
            return existing;
        const measured = { ...measureDrift(samples), runId };
        this.seenDriftRuns.set(runId, measured);
        return measured;
    }
    usageFor(executionId) {
        const perExecution = this.usageByExecution.get(executionId);
        if (perExecution === undefined)
            return undefined;
        return {
            timer: {
                runs: perExecution.timer.assessments,
                inputTokens: perExecution.timer.inputTokens,
                outputTokens: perExecution.timer.outputTokens,
                unknown: perExecution.timer.unknownUsageAssessments > 0,
            },
            events: {
                runs: perExecution.events.assessments,
                inputTokens: perExecution.events.inputTokens,
                outputTokens: perExecution.events.outputTokens,
                unknown: perExecution.events.unknownUsageAssessments > 0,
            },
            unknown: perExecution.timer.unknownUsageAssessments > 0 ||
                perExecution.events.unknownUsageAssessments > 0,
        };
    }
    recordOverhead(kind, amount) {
        if (!Number.isFinite(amount) || amount <= 0)
            return;
        this.overhead[kind] = (this.overhead[kind] ?? 0) + amount;
    }
    recordDelivery(intakeAt, completedAt) {
        if (!Number.isFinite(intakeAt) || !Number.isFinite(completedAt) || completedAt < intakeAt)
            return;
        if (this.delivery !== undefined)
            return;
        this.delivery = { intakeAt, completedAt };
    }
    snapshot() {
        const durations = {};
        for (const phase of PHASES) {
            const samples = [...(this.durationSamples.get(phase)?.values() ?? [])];
            if (samples.length > 0)
                durations[phase] = summarize(samples);
        }
        const bucketView = (bucket) => ({
            assessments: bucket.assessments,
            attempts: bucket.attempts,
            retries: bucket.retries,
            inputTokens: bucket.inputTokens,
            outputTokens: bucket.outputTokens,
            totalTokens: bucket.totalTokens,
            unknownUsageAssessments: bucket.unknownUsageAssessments,
            routes: { ...bucket.routes },
        });
        const byCause = {};
        for (const [cause, bucket] of this.byCause)
            byCause[cause] = bucketView(bucket);
        const totalTokens = this.inputTokens + this.outputTokens;
        const yieldByCause = {};
        for (const cause of this.usefulSplitsByCause.keys()) {
            const tokens = this.tokensByCause.get(cause) ?? 0;
            yieldByCause[cause] =
                tokens > 0 && !this.unknownUsageByCause.has(cause)
                    ? ((this.usefulSplitsByCause.get(cause) ?? 0) * 1000) / tokens
                    : null;
        }
        const driftMeasurements = [...this.seenDriftRuns.values()];
        const drifted = driftMeasurements.filter((measurement) => measurement.driftDetected);
        return {
            durations,
            assessments: {
                triggerCounts: { ...this.triggerCounts },
                mixedCaptures: this.mixedCaptures,
                latency: summarize(this.assessmentLatencies),
                coverage: {
                    examined: this.examined,
                    outstanding: this.outstanding,
                    ratio: this.outstanding > 0 ? this.examined / this.outstanding : null,
                },
                buckets: { timer: bucketView(this.buckets.timer), events: bucketView(this.buckets.events) },
                byCause,
                routes: { ...this.routes },
                attempts: this.attempts,
                retries: this.retries,
                inputTokens: this.inputTokens,
                outputTokens: this.outputTokens,
                totalTokens,
                unknownUsageAssessments: this.unknownUsageAssessments,
                proposedSplits: this.proposedSplits,
                usefulSplits: this.usefulSplits,
                yieldPer1000Tokens: totalTokens > 0 && this.unknownUsageAssessments === 0
                    ? (this.usefulSplits * 1000) / totalTokens
                    : null,
                yieldByCause,
            },
            idle: {
                avoidableSlotSeconds: this.avoidableSlotSecondsTotal,
                intervals: this.idleIntervals,
            },
            drift: {
                runs: driftMeasurements.length,
                overlappedRuns: driftMeasurements.filter((measurement) => measurement.overlapped).length,
                driftedRuns: drifted.length,
                runsWithoutDrift: driftMeasurements.filter((measurement) => measurement.overlapped && !measurement.driftDetected).length,
                totalDriftMs: drifted.reduce((sum, measurement) => sum + (measurement.driftMs ?? 0), 0),
                totalRestoredOverlapMs: drifted.reduce((sum, measurement) => sum + (measurement.restoredOverlapMs ?? 0), 0),
                measurements: driftMeasurements,
            },
            deliveryMs: this.delivery === undefined ? null : this.delivery.completedAt - this.delivery.intakeAt,
            overhead: { ...this.overhead },
        };
    }
}
