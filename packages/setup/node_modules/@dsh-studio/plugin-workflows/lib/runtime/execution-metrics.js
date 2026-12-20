/**
 * Pure execution metrics for the low-latency Workflows engine (D10/D12).
 * No I/O and no ambient clock: callers inject `now`, so reports stay deterministic.
 * Retries, recovery and re-queues advance the injected clock; they are never
 * subtracted from or reset by the trigger-to-actionable-result timer.
 */
export const EXECUTION_PHASE_NAMES = [
    'request',
    'admission',
    'inputsPrepared',
    'snapshotPrepared',
    'activation',
    'reviewerQueued',
    'reviewerTTFT',
    'reviewerTokens',
    'reviewerToolCalls',
    'reviewerCompleted',
    'evidencePublished',
    'gateReady',
    'nextStep',
];
export const TIMELINE_PHASES = [
    'admission',
    'inputsPrepared',
    'snapshotPrepared',
    'activation',
    'reviewerQueued',
    'reviewerTTFT',
    'reviewerCompleted',
    'evidencePublished',
    'gateReady',
    'nextStep',
];
export const USAGE_PHASES = ['reviewerTokens', 'reviewerToolCalls'];
/** Every phase duration is the gap to its fixed predecessor; missing predecessors omit the sample. */
export const PHASE_PREDECESSOR = {
    admission: 'request',
    inputsPrepared: 'admission',
    snapshotPrepared: 'inputsPrepared',
    activation: 'snapshotPrepared',
    reviewerQueued: 'activation',
    reviewerTTFT: 'reviewerQueued',
    reviewerCompleted: 'reviewerTTFT',
    evidencePublished: 'reviewerCompleted',
    gateReady: 'evidencePublished',
    nextStep: 'gateReady',
};
export const WORKLOAD_KINDS = ['warm', 'cold'];
export const WORKFLOW_TYPES = [
    'task-review',
    'lane-review',
    'section-review',
    'spec-review',
    'integration',
    'verify',
    'retro',
    'intent',
    'due',
    'retry',
    'recovery',
];
export const EMPTY_PERCENTILE_SUMMARY = {
    count: 0,
    p50Ms: 0,
    p95Ms: 0,
    p99Ms: 0,
    maxMs: 0,
};
const roundMs = (value) => Math.round(value * 1000) / 1000;
/** Nearest-rank percentiles (matching scripts/manual/bench-session-responsiveness.mjs). */
export function percentileSummary(values) {
    const sorted = values
        .filter((value) => Number.isFinite(value))
        .map((value) => Math.max(0, value))
        .sort((left, right) => left - right);
    const count = sorted.length;
    if (count === 0)
        return EMPTY_PERCENTILE_SUMMARY;
    const at = (fraction) => {
        const index = Math.min(count - 1, Math.max(0, Math.ceil(fraction * count) - 1));
        return sorted[index] ?? 0;
    };
    return {
        count,
        p50Ms: roundMs(at(0.5)),
        p95Ms: roundMs(at(0.95)),
        p99Ms: roundMs(at(0.99)),
        maxMs: roundMs(sorted[count - 1] ?? 0),
    };
}
export const FULL_RUN_BUDGETS = {
    'task-review': { p95Ms: 45_000, p99Ms: 90_000 },
    'lane-review': { p95Ms: 90_000, p99Ms: 180_000 },
    'section-review': { p95Ms: 90_000, p99Ms: 180_000 },
    'spec-review': { p95Ms: 90_000, p99Ms: 180_000 },
    integration: { p95Ms: 180_000, p99Ms: 360_000 },
    verify: { p95Ms: 15_000, p99Ms: 30_000 },
    retro: { p95Ms: 45_000, p99Ms: 90_000 },
    intent: { p95Ms: 300, p99Ms: 1_000 },
    due: { p95Ms: 250, p99Ms: 1_000 },
    retry: { p95Ms: 500, p99Ms: 2_000 },
    recovery: { p95Ms: 2_000, p99Ms: 5_000 },
};
/** Unknown workflow types are admitted under the generic warm-engine-overhead budget. */
export const GENERIC_FULL_RUN_BUDGET = { p95Ms: 1_500, p99Ms: 4_000 };
export function isKnownWorkflowType(workflowType) {
    return Object.hasOwn(FULL_RUN_BUDGETS, workflowType);
}
export function fullRunBudget(workflowType) {
    return isKnownWorkflowType(workflowType)
        ? FULL_RUN_BUDGETS[workflowType]
        : GENERIC_FULL_RUN_BUDGET;
}
export const ENGINE_SLO_RULES = [
    {
        id: 'engine.admission.warm',
        label: 'admission',
        metric: 'admission',
        workload: 'warm',
        budget: { p95Ms: 100 },
    },
    {
        id: 'engine.admission.cold',
        label: 'admission',
        metric: 'admission',
        workload: 'cold',
        budget: { p95Ms: 100 },
    },
    {
        id: 'engine.inputsPrepared.warm',
        label: 'warm inputs',
        metric: 'inputsPrepared',
        workload: 'warm',
        budget: { p95Ms: 50 },
    },
    {
        id: 'engine.snapshotPrepared.warm',
        label: 'incremental snapshot',
        metric: 'snapshotPrepared',
        workload: 'warm',
        budget: { p95Ms: 500 },
    },
    {
        id: 'engine.snapshotPrepared.cold',
        label: 'cold snapshot',
        metric: 'snapshotPrepared',
        workload: 'cold',
        budget: { p95Ms: 5_000, p99Ms: 10_000 },
    },
    {
        id: 'engine.activation.warm',
        label: 'activation',
        metric: 'activation',
        workload: 'warm',
        budget: { p95Ms: 500 },
    },
    {
        id: 'engine.activation.cold',
        label: 'activation',
        metric: 'activation',
        workload: 'cold',
        budget: { p95Ms: 500 },
    },
    {
        id: 'engine.gateReady.warm',
        label: 'evidence→gate',
        metric: 'gateReady',
        workload: 'warm',
        budget: { p95Ms: 50 },
    },
    {
        id: 'engine.gateReady.cold',
        label: 'evidence→gate',
        metric: 'gateReady',
        workload: 'cold',
        budget: { p95Ms: 50 },
    },
    {
        id: 'engine.nextStep.warm',
        label: 'gate→next step',
        metric: 'nextStep',
        workload: 'warm',
        budget: { p95Ms: 100 },
    },
    {
        id: 'engine.nextStep.cold',
        label: 'gate→next step',
        metric: 'nextStep',
        workload: 'cold',
        budget: { p95Ms: 100 },
    },
    {
        id: 'engine.engineOverheadMs.warm',
        label: 'warm engine overhead',
        metric: 'engineOverheadMs',
        workload: 'warm',
        budget: { p95Ms: 1_500, p99Ms: 4_000 },
    },
];
const nonNegative = (value) => value !== undefined && Number.isFinite(value) ? Math.max(0, value) : 0;
function emptyTimelineSummaries() {
    return Object.fromEntries(TIMELINE_PHASES.map((phase) => [phase, EMPTY_PERCENTILE_SUMMARY]));
}
function mean(values) {
    if (values.length === 0)
        return 0;
    return roundMs(values.reduce((total, value) => total + value, 0) / values.length);
}
export function unionDurationMs(intervals) {
    const valid = intervals
        .filter((interval) => Number.isFinite(interval.fromMs) &&
        Number.isFinite(interval.toMs) &&
        interval.toMs > interval.fromMs)
        .map((interval) => ({ fromMs: Math.max(0, interval.fromMs), toMs: interval.toMs }))
        .sort((left, right) => left.fromMs - right.fromMs || left.toMs - right.toMs);
    let total = 0;
    let currentFrom;
    let currentTo;
    for (const interval of valid) {
        if (currentTo === undefined || interval.fromMs > currentTo) {
            if (currentFrom !== undefined && currentTo !== undefined)
                total += currentTo - currentFrom;
            currentFrom = interval.fromMs;
            currentTo = interval.toMs;
        }
        else if (interval.toMs > currentTo) {
            currentTo = interval.toMs;
        }
    }
    if (currentFrom !== undefined && currentTo !== undefined)
        total += currentTo - currentFrom;
    return roundMs(total);
}
function snapshotRun(run) {
    const milestones = { ...run.milestones };
    const attempts = { ...run.attempts };
    const phaseDurationsMs = {};
    for (const phase of TIMELINE_PHASES) {
        const at = milestones[phase];
        if (at === undefined)
            continue;
        const predecessor = PHASE_PREDECESSOR[phase];
        const previousAt = predecessor === 'request' ? run.requestAt : milestones[predecessor];
        if (previousAt === undefined)
            continue;
        phaseDurationsMs[phase] = roundMs(Math.max(0, at - previousAt));
    }
    const nextStepAt = milestones.nextStep;
    const completed = nextStepAt !== undefined;
    const triggerToActionableResultMs = nextStepAt === undefined ? undefined : roundMs(Math.max(0, nextStepAt - run.requestAt));
    let providerQueueMs = run.providerQueueMs;
    let providerTtftMs = run.providerTtftMs;
    let providerGenerationMs = run.providerGenerationMs;
    if (run.providerCalls === 0) {
        const queuedAt = milestones.reviewerQueued;
        const ttftAt = milestones.reviewerTTFT;
        const completedAt = milestones.reviewerCompleted;
        providerQueueMs = 0;
        providerTtftMs =
            queuedAt !== undefined && ttftAt !== undefined ? Math.max(0, ttftAt - queuedAt) : 0;
        providerGenerationMs =
            ttftAt !== undefined && completedAt !== undefined ? Math.max(0, completedAt - ttftAt) : 0;
    }
    providerQueueMs = roundMs(providerQueueMs);
    providerTtftMs = roundMs(providerTtftMs);
    providerGenerationMs = roundMs(providerGenerationMs);
    const providerMs = roundMs(providerQueueMs + providerTtftMs + providerGenerationMs);
    const engineMs = triggerToActionableResultMs === undefined
        ? undefined
        : roundMs(Math.max(0, triggerToActionableResultMs - providerMs));
    const blockedIntervals = [...run.blockedSpans];
    if (run.start.blocksSdlc === true && nextStepAt !== undefined && nextStepAt > run.requestAt) {
        blockedIntervals.push({ fromMs: run.requestAt, toMs: nextStepAt });
    }
    const interruptionMs = roundMs(run.retryMs + run.recoveryMs + run.requeueMs);
    return {
        runId: run.start.runId,
        workflowType: run.start.workflowType,
        workload: run.start.workload ?? 'warm',
        ...(run.start.requestId === undefined ? {} : { requestId: run.start.requestId }),
        ...(run.start.sessionId === undefined ? {} : { sessionId: run.start.sessionId }),
        ...(run.start.processId === undefined ? {} : { processId: run.start.processId }),
        requestAt: run.requestAt,
        milestones,
        attempts,
        phaseDurationsMs,
        completed,
        ...(triggerToActionableResultMs === undefined ? {} : { triggerToActionableResultMs }),
        blockedIntervals,
        providerQueueMs,
        providerTtftMs,
        providerGenerationMs,
        providerMs,
        ...(engineMs === undefined ? {} : { engineMs }),
        tokens: run.tokens,
        toolCalls: run.toolCalls,
        interruptions: {
            retries: run.retries,
            recoveries: run.recoveries,
            requeues: run.requeues,
            retryMs: roundMs(run.retryMs),
            recoveryMs: roundMs(run.recoveryMs),
            requeueMs: roundMs(run.requeueMs),
            totalMs: interruptionMs,
        },
        cacheHits: run.cacheHits,
        cacheMisses: run.cacheMisses,
        singleFlightJoins: run.singleFlightJoins,
    };
}
function summarizePhases(runs) {
    const summaries = emptyTimelineSummaries();
    for (const phase of TIMELINE_PHASES) {
        const values = [];
        for (const run of runs) {
            const duration = run.phaseDurationsMs[phase];
            if (duration !== undefined)
                values.push(duration);
        }
        summaries[phase] = percentileSummary(values);
    }
    return summaries;
}
function summarizeWorkload(runs) {
    const completed = runs.filter((run) => run.triggerToActionableResultMs !== undefined);
    return {
        runCount: runs.length,
        completedRuns: completed.length,
        phases: summarizePhases(runs),
        triggerToActionableResult: percentileSummary(completed.map((run) => run.triggerToActionableResultMs ?? 0)),
        engineOverheadMs: percentileSummary(completed.map((run) => run.engineMs).filter((value) => value !== undefined)),
        providerMs: percentileSummary(completed.map((run) => run.providerMs)),
    };
}
function summarizeInterruptions(runs) {
    let retries = 0;
    let recoveries = 0;
    let requeues = 0;
    let retryMs = 0;
    let recoveryMs = 0;
    let requeueMs = 0;
    for (const run of runs) {
        retries += run.interruptions.retries;
        recoveries += run.interruptions.recoveries;
        requeues += run.interruptions.requeues;
        retryMs += run.interruptions.retryMs;
        recoveryMs += run.interruptions.recoveryMs;
        requeueMs += run.interruptions.requeueMs;
    }
    return {
        retries,
        recoveries,
        requeues,
        retryMs: roundMs(retryMs),
        recoveryMs: roundMs(recoveryMs),
        requeueMs: roundMs(requeueMs),
        totalMs: roundMs(retryMs + recoveryMs + requeueMs),
    };
}
function summarizeCache(runs) {
    let hits = 0;
    let misses = 0;
    let singleFlightJoins = 0;
    for (const run of runs) {
        hits += run.cacheHits;
        misses += run.cacheMisses;
        singleFlightJoins += run.singleFlightJoins;
    }
    const lookups = hits + misses;
    return {
        hits,
        misses,
        hitRatio: lookups === 0 ? 0 : roundMs(hits / lookups),
        singleFlightJoins,
    };
}
export function summarizeRuns(runs) {
    const completed = runs.filter((run) => run.triggerToActionableResultMs !== undefined);
    const tokens = completed.map((run) => run.tokens);
    const toolCalls = completed.map((run) => run.toolCalls);
    const tokenTotal = tokens.reduce((total, value) => total + value, 0);
    const toolCallTotal = toolCalls.reduce((total, value) => total + value, 0);
    const byWorkflowTypeMutable = {};
    for (const workflowType of new Set(runs.map((run) => run.workflowType))) {
        const group = runs.filter((run) => run.workflowType === workflowType);
        const groupCompleted = group.filter((run) => run.triggerToActionableResultMs !== undefined);
        byWorkflowTypeMutable[workflowType] = {
            runCount: group.length,
            completedRuns: groupCompleted.length,
            triggerToActionableResult: percentileSummary(groupCompleted.map((run) => run.triggerToActionableResultMs ?? 0)),
        };
    }
    const byWorkload = {
        warm: summarizeWorkload(runs.filter((run) => run.workload === 'warm')),
        cold: summarizeWorkload(runs.filter((run) => run.workload === 'cold')),
    };
    const blockedIntervals = runs.flatMap((run) => run.blockedIntervals);
    return {
        runCount: runs.length,
        completedRuns: completed.length,
        runs,
        phases: summarizePhases(runs),
        triggerToActionableResult: percentileSummary(completed.map((run) => run.triggerToActionableResultMs ?? 0)),
        engineOverheadMs: percentileSummary(completed.map((run) => run.engineMs).filter((value) => value !== undefined)),
        sdlcBlockedMs: unionDurationMs(blockedIntervals),
        provider: {
            queueMs: percentileSummary(completed.map((run) => run.providerQueueMs)),
            ttftMs: percentileSummary(completed.map((run) => run.providerTtftMs)),
            generationMs: percentileSummary(completed.map((run) => run.providerGenerationMs)),
            totalMs: percentileSummary(completed.map((run) => run.providerMs)),
            tokens: {
                total: tokenTotal,
                average: mean(tokens),
                max: tokens.length === 0 ? 0 : Math.max(...tokens),
            },
            toolCalls: {
                total: toolCallTotal,
                average: mean(toolCalls),
                max: toolCalls.length === 0 ? 0 : Math.max(...toolCalls),
            },
        },
        interruptions: summarizeInterruptions(runs),
        cache: summarizeCache(runs),
        byWorkflowType: byWorkflowTypeMutable,
        byWorkload,
    };
}
/** Bounded in-memory execution metrics recorder. It never performs I/O. */
export class ExecutionMetrics {
    now;
    runMap = new Map();
    cacheHits = 0;
    cacheMisses = 0;
    singleFlightJoins = 0;
    constructor(options = {}) {
        this.now = options.now ?? (() => performance.now());
    }
    beginRun(start) {
        if (this.runMap.has(start.runId)) {
            throw new Error(`execution metrics run already exists: ${start.runId}`);
        }
        const at = start.at ?? this.now();
        if (!Number.isFinite(at))
            throw new Error('execution metrics request timestamp must be finite');
        this.runMap.set(start.runId, {
            start,
            requestAt: at,
            milestones: {},
            attempts: {},
            providerCalls: 0,
            providerQueueMs: 0,
            providerTtftMs: 0,
            providerGenerationMs: 0,
            tokens: 0,
            toolCalls: 0,
            retries: 0,
            recoveries: 0,
            requeues: 0,
            retryMs: 0,
            recoveryMs: 0,
            requeueMs: 0,
            cacheHits: 0,
            cacheMisses: 0,
            singleFlightJoins: 0,
            blockedSpans: [],
        });
    }
    /**
     * Marks a milestone. Re-marking a phase (re-preparation/retry) advances it
     * monotonically and counts an attempt; `requestAt` is never moved.
     */
    mark(runId, phase, at) {
        const run = this.requireRun(runId);
        const timestamp = at ?? this.now();
        if (!Number.isFinite(timestamp))
            throw new Error('execution metrics phase timestamp must be finite');
        const existing = run.milestones[phase];
        run.milestones[phase] = existing === undefined ? timestamp : Math.max(existing, timestamp);
        run.attempts[phase] = (run.attempts[phase] ?? 0) + 1;
    }
    recordProvider(runId, sample = {}) {
        const run = this.requireRun(runId);
        run.providerCalls += 1;
        run.providerQueueMs += nonNegative(sample.queueMs);
        run.providerTtftMs += nonNegative(sample.ttftMs);
        if (sample.generationMs !== undefined) {
            run.providerGenerationMs += nonNegative(sample.generationMs);
        }
        else {
            const ttftAt = run.milestones.reviewerTTFT;
            const completedAt = run.milestones.reviewerCompleted;
            if (ttftAt !== undefined && completedAt !== undefined) {
                run.providerGenerationMs += Math.max(0, completedAt - ttftAt);
            }
        }
        run.tokens += nonNegative(sample.tokens);
        run.toolCalls += nonNegative(sample.toolCalls);
    }
    recordInterruption(runId, kind, durationMs = 0) {
        const run = this.requireRun(runId);
        const duration = nonNegative(durationMs);
        if (kind === 'retry') {
            run.retries += 1;
            run.retryMs += duration;
        }
        else if (kind === 'recovery') {
            run.recoveries += 1;
            run.recoveryMs += duration;
        }
        else {
            run.requeues += 1;
            run.requeueMs += duration;
        }
    }
    recordCacheHit(runId) {
        this.cacheHits += 1;
        if (runId !== undefined)
            this.requireRun(runId).cacheHits += 1;
    }
    recordCacheMiss(runId) {
        this.cacheMisses += 1;
        if (runId !== undefined)
            this.requireRun(runId).cacheMisses += 1;
    }
    recordSingleFlightJoin(runId) {
        this.singleFlightJoins += 1;
        if (runId !== undefined)
            this.requireRun(runId).singleFlightJoins += 1;
    }
    recordBlockedSpan(runId, fromMs, toMs) {
        const run = this.requireRun(runId);
        if (Number.isFinite(fromMs) && Number.isFinite(toMs) && toMs > fromMs) {
            run.blockedSpans.push({ fromMs: Math.max(0, fromMs), toMs });
        }
    }
    runs() {
        return [...this.runMap.values()].map(snapshotRun);
    }
    runMetrics(runId) {
        const run = this.runMap.get(runId);
        return run === undefined ? undefined : snapshotRun(run);
    }
    triggerToActionableResult(runId) {
        const run = this.runMap.get(runId);
        if (run === undefined)
            return undefined;
        const nextStepAt = run.milestones.nextStep;
        if (nextStepAt === undefined)
            return undefined;
        return roundMs(Math.max(0, nextStepAt - run.requestAt));
    }
    sdlcBlockedMs(runId) {
        const runs = runId === undefined ? [...this.runMap.values()] : [this.requireRun(runId)];
        return unionDurationMs(runs.map(snapshotRun).flatMap((run) => run.blockedIntervals));
    }
    report() {
        const report = summarizeRuns(this.runs());
        return {
            ...report,
            cache: {
                hits: this.cacheHits,
                misses: this.cacheMisses,
                hitRatio: this.cacheHits + this.cacheMisses === 0
                    ? 0
                    : roundMs(this.cacheHits / (this.cacheHits + this.cacheMisses)),
                singleFlightJoins: this.singleFlightJoins,
            },
        };
    }
    clear() {
        this.runMap.clear();
        this.cacheHits = 0;
        this.cacheMisses = 0;
        this.singleFlightJoins = 0;
    }
    requireRun(runId) {
        const run = this.runMap.get(runId);
        if (run === undefined)
            throw new Error(`unknown execution metrics run: ${runId}`);
        return run;
    }
}
function checkBudget(observed, budget) {
    const breaches = [];
    if (budget.p95Ms !== undefined && observed.p95Ms > budget.p95Ms) {
        breaches.push({
            percentile: 'p95',
            observedMs: observed.p95Ms,
            budgetMs: budget.p95Ms,
            excessMs: roundMs(observed.p95Ms - budget.p95Ms),
        });
    }
    if (budget.p99Ms !== undefined && observed.p99Ms > budget.p99Ms) {
        breaches.push({
            percentile: 'p99',
            observedMs: observed.p99Ms,
            budgetMs: budget.p99Ms,
            excessMs: roundMs(observed.p99Ms - budget.p99Ms),
        });
    }
    if (budget.maxMs !== undefined && observed.maxMs > budget.maxMs) {
        breaches.push({
            percentile: 'max',
            observedMs: observed.maxMs,
            budgetMs: budget.maxMs,
            excessMs: roundMs(observed.maxMs - budget.maxMs),
        });
    }
    const excessMs = breaches.reduce((max, breach) => Math.max(max, breach.excessMs), 0);
    return { pass: breaches.length === 0, excessMs, breaches };
}
function describeObserved(observed, budget) {
    const parts = [];
    const op = (actual, limit) => `${formatMs(actual)}ms ${actual > limit ? '>' : '<='} ${formatMs(limit)}ms`;
    if (budget.p95Ms !== undefined)
        parts.push(`p95 ${op(observed.p95Ms, budget.p95Ms)}`);
    if (budget.p99Ms !== undefined)
        parts.push(`p99 ${op(observed.p99Ms, budget.p99Ms)}`);
    if (budget.maxMs !== undefined)
        parts.push(`max ${op(observed.maxMs, budget.maxMs)}`);
    return parts.join(', ');
}
function formatMs(value) {
    return String(roundMs(value));
}
function describeAttribution(attribution) {
    const parts = [];
    if (attribution.providerMs !== undefined) {
        const providerParts = [`provider ${formatMs(attribution.providerMs)}ms`];
        if (attribution.queueMs !== undefined) {
            providerParts.push(`queue ${formatMs(attribution.queueMs)}ms`);
        }
        if (attribution.ttftMs !== undefined) {
            providerParts.push(`ttft ${formatMs(attribution.ttftMs)}ms`);
        }
        if (attribution.generationMs !== undefined) {
            providerParts.push(`generation ${formatMs(attribution.generationMs)}ms`);
        }
        parts.push(providerParts.join(' '));
    }
    if (attribution.engineMs !== undefined) {
        parts.push(`engine ${formatMs(attribution.engineMs)}ms`);
    }
    if (attribution.dominantPhase !== undefined) {
        parts.push(`dominant phase ${attribution.dominantPhase} ${formatMs(attribution.dominantPhaseMs ?? 0)}ms`);
    }
    return parts.join(', ');
}
function buildCheckMessage(id, label, observed, budget, pass, excessMs, attribution) {
    const summary = describeObserved(observed, budget);
    const attributionText = describeAttribution(attribution);
    if (pass) {
        return `${id} [${label}] passed (n=${observed.count}): ${summary}`;
    }
    const excess = attributionText ? `; attribution: ${attributionText}` : '';
    return `${id} [${label}] failed (n=${observed.count}): ${summary}; excess ${formatMs(excessMs)}ms${excess}`;
}
function meanOf(runs, pick) {
    const values = [];
    for (const run of runs) {
        const value = pick(run);
        if (value !== undefined)
            values.push(value);
    }
    return mean(values);
}
function dominantEnginePhase(runs) {
    let best;
    for (const phase of TIMELINE_PHASES) {
        if (phase === 'reviewerQueued' || phase === 'reviewerTTFT' || phase === 'reviewerCompleted') {
            continue;
        }
        const value = meanOf(runs, (run) => run.phaseDurationsMs[phase]);
        if (value > 0 && (best === undefined || value > best.meanMs)) {
            best = { phase, meanMs: value };
        }
    }
    return best;
}
function workflowAttribution(runs, workflowType) {
    const matching = runs.filter((run) => run.workflowType === workflowType && run.triggerToActionableResultMs !== undefined);
    const dominant = dominantEnginePhase(matching);
    return {
        metric: 'triggerToActionableResult',
        engineMs: meanOf(matching, (run) => run.engineMs),
        providerMs: meanOf(matching, (run) => run.providerMs),
        queueMs: meanOf(matching, (run) => run.providerQueueMs),
        ttftMs: meanOf(matching, (run) => run.providerTtftMs),
        generationMs: meanOf(matching, (run) => run.providerGenerationMs),
        ...(dominant === undefined
            ? {}
            : { dominantPhase: dominant.phase, dominantPhaseMs: dominant.meanMs }),
    };
}
export function evaluateSlo(report) {
    const checks = [];
    for (const rule of ENGINE_SLO_RULES) {
        const workloadSummary = report.byWorkload[rule.workload];
        const observed = rule.metric === 'engineOverheadMs'
            ? workloadSummary.engineOverheadMs
            : workloadSummary.phases[rule.metric];
        if (observed.count === 0)
            continue;
        const budgetCheck = checkBudget(observed, rule.budget);
        const workloadRuns = report.runs.filter((run) => run.workload === rule.workload);
        const attribution = rule.metric === 'engineOverheadMs'
            ? (() => {
                const dominant = dominantEnginePhase(workloadRuns.filter((run) => run.triggerToActionableResultMs !== undefined));
                return {
                    metric: rule.metric,
                    engineMs: observed.p95Ms,
                    ...(dominant === undefined
                        ? {}
                        : { dominantPhase: dominant.phase, dominantPhaseMs: dominant.meanMs }),
                };
            })()
            : {
                metric: rule.metric,
                phase: rule.metric,
                engineMs: observed.p95Ms,
                dominantPhase: rule.metric,
                dominantPhaseMs: observed.p95Ms,
            };
        checks.push({
            id: rule.id,
            group: 'engine',
            label: rule.label,
            metric: rule.metric,
            workload: rule.workload,
            observed,
            budget: rule.budget,
            pass: budgetCheck.pass,
            excessMs: budgetCheck.excessMs,
            attribution,
            message: buildCheckMessage(rule.id, rule.label, observed, rule.budget, budgetCheck.pass, budgetCheck.excessMs, attribution),
        });
    }
    for (const [workflowType, summary] of Object.entries(report.byWorkflowType)) {
        if (summary.completedRuns === 0)
            continue;
        const budgetSource = isKnownWorkflowType(workflowType)
            ? 'workflow'
            : 'generic';
        const budget = fullRunBudget(workflowType);
        const observed = summary.triggerToActionableResult;
        const budgetCheck = checkBudget(observed, budget);
        const attribution = workflowAttribution(report.runs, workflowType);
        const id = `full-run.${workflowType}`;
        const label = `trigger-to-actionable-result (${workflowType})`;
        checks.push({
            id,
            group: 'full-run',
            label,
            metric: 'triggerToActionableResult',
            workflowType,
            budgetSource,
            observed,
            budget,
            pass: budgetCheck.pass,
            excessMs: budgetCheck.excessMs,
            attribution,
            message: buildCheckMessage(id, label, observed, budget, budgetCheck.pass, budgetCheck.excessMs, attribution),
        });
    }
    const failures = checks.filter((check) => !check.pass);
    return {
        pass: failures.length === 0,
        checks,
        failures,
        failureMessages: failures.map((failure) => failure.message),
    };
}
export const PERFORMANCE_INTEGRITY_COUNTERS = [
    'missingTriggers',
    'duplicateTriggers',
    'partialSnapshots',
    'lostEvidence',
    'weakenedReviews',
];
function isIntervalLike(value) {
    if (typeof value !== 'object' || value === null)
        return false;
    const record = value;
    return (record.unit === 'ms' &&
        typeof record.count === 'number' &&
        typeof record.median === 'number' &&
        typeof record.p95 === 'number' &&
        typeof record.p99 === 'number' &&
        typeof record.max === 'number');
}
function parseReport(input) {
    const value = typeof input === 'string' ? JSON.parse(input) : input;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('performance report must be a JSON object');
    }
    return value;
}
export function comparePerformanceReports(baselineInput, candidateInput, options = {}) {
    const baseline = parseReport(baselineInput);
    const candidate = parseReport(candidateInput);
    const relativeTolerance = Math.max(0, options.relativeTolerance ?? 0.05);
    const absoluteToleranceMs = Math.max(0, options.absoluteToleranceMs ?? 1);
    const regressions = [];
    let comparedMetrics = 0;
    const baselineIntervals = baseline.intervals ?? {};
    const candidateIntervals = candidate.intervals ?? {};
    for (const [scenario, baselineScenario] of Object.entries(baselineIntervals)) {
        if (typeof baselineScenario !== 'object' || baselineScenario === null)
            continue;
        const candidateScenario = candidateIntervals[scenario];
        if (typeof candidateScenario !== 'object' || candidateScenario === null) {
            const reason = `missing scenario ${scenario}`;
            regressions.push({
                path: scenario,
                metric: 'coverage',
                reason,
                message: `regression: ${reason}`,
            });
            continue;
        }
        for (const [metricName, baselineValue] of Object.entries(baselineScenario)) {
            if (!isIntervalLike(baselineValue))
                continue;
            const path = `${scenario}.${metricName}`;
            const candidateValue = candidateScenario[metricName];
            if (!isIntervalLike(candidateValue)) {
                const reason = `missing metric ${path}`;
                regressions.push({
                    path,
                    metric: 'coverage',
                    reason,
                    message: `regression: ${reason}`,
                });
                continue;
            }
            comparedMetrics += 1;
            if (candidateValue.count < baselineValue.count) {
                const reason = `sample count dropped for ${path}: ${baselineValue.count} -> ${candidateValue.count}`;
                regressions.push({
                    path,
                    metric: 'coverage',
                    baselineMs: baselineValue.count,
                    candidateMs: candidateValue.count,
                    reason,
                    message: `regression: ${reason}`,
                });
            }
            const percentiles = [
                ['p50', 'median'],
                ['p95', 'p95'],
                ['p99', 'p99'],
                ['max', 'max'],
            ];
            for (const [metric, key] of percentiles) {
                const before = baselineValue[key];
                const after = candidateValue[key];
                const allowed = before * (1 + relativeTolerance) + absoluteToleranceMs;
                if (after > allowed) {
                    const deltaMs = roundMs(after - before);
                    const deltaPct = before === 0 ? undefined : roundMs((deltaMs / before) * 100);
                    const reason = `${path} ${metric} regressed: ${formatMs(before)}ms -> ${formatMs(after)}ms (+${formatMs(deltaMs)}ms, allowed ${formatMs(allowed)}ms)`;
                    regressions.push({
                        path,
                        metric,
                        baselineMs: before,
                        candidateMs: after,
                        deltaMs,
                        ...(deltaPct === undefined ? {} : { deltaPct }),
                        reason,
                        message: `regression: ${reason}`,
                    });
                }
            }
        }
    }
    const baselineIntegrity = baseline.integrity ?? {};
    const candidateIntegrity = candidate.integrity ?? {};
    for (const counter of PERFORMANCE_INTEGRITY_COUNTERS) {
        const before = baselineIntegrity[counter] ?? 0;
        const after = candidateIntegrity[counter] ?? 0;
        if (after > 0 && after > before) {
            const reason = `integrity regression ${counter}: ${before} -> ${after}`;
            regressions.push({
                path: `integrity.${counter}`,
                metric: 'integrity',
                reason,
                message: `regression: ${reason}`,
            });
        }
    }
    if (candidate.slo?.pass === false) {
        const failures = candidate.slo.failures !== undefined && candidate.slo.failures.length > 0
            ? candidate.slo.failures
            : ['candidate SLO evaluation failed'];
        for (const failure of failures) {
            regressions.push({
                path: 'slo',
                metric: 'slo',
                reason: failure,
                message: `SLO regression: ${failure}`,
            });
        }
    }
    const failureMessages = regressions.map((regression) => regression.message);
    return {
        pass: regressions.length === 0,
        comparedMetrics,
        regressions,
        failureMessages,
        failMessage: failureMessages.join('\n'),
    };
}
