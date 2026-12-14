import { reviewCompletionObservation } from './performance-evidence.js';
function unavailable(reason, remedy) {
    return { ok: false, reason, ...(remedy === undefined ? {} : { remedy }) };
}
function observationOfPhase(record) {
    const completed = record.startedAt !== undefined &&
        record.completedAt !== undefined &&
        record.completedAt > record.startedAt;
    const durations = completed ? [record.completedAt - record.startedAt] : [];
    const coverage = record.coverage ?? (completed ? undefined : 0);
    return {
        id: record.id,
        component: record.component,
        lossClass: record.lossClass ?? 'workflow-phase',
        mechanism: record.mechanism,
        source: 'workflows',
        durations,
        ...(record.occurrences === undefined ? {} : { occurrences: record.occurrences }),
        ...(record.samples === undefined ? {} : { samples: record.samples }),
        ...(record.baselineSamples === undefined ? {} : { baselineSamples: record.baselineSamples }),
        ...(record.claim === undefined ? {} : { claim: record.claim }),
        ...(record.tasks === undefined ? {} : { tasks: record.tasks }),
        ...(record.ownerWaits === undefined ? {} : { ownerWaits: record.ownerWaits }),
        ...(record.taskGraphs === undefined ? {} : { taskGraphs: record.taskGraphs }),
        ...(record.baseline === undefined ? {} : { baseline: record.baseline }),
        ...(record.resources === undefined ? {} : { resources: record.resources }),
        ...(record.factors === undefined ? {} : { factors: record.factors }),
        ...(coverage === undefined ? {} : { coverage }),
        refs: [
            ...(record.refs ?? []),
            'workflows:phase',
            ...(completed ? ['workflows:completed'] : ['workflows:unfinished']),
        ],
        ...(record.verification === undefined ? {} : { verification: record.verification }),
        ...(record.sharedMechanisms === undefined ? {} : { sharedMechanisms: record.sharedMechanisms }),
        ...(record.ownerImpact === undefined ? {} : { ownerImpact: record.ownerImpact }),
        ...(record.gap === undefined ? {} : { gap: record.gap }),
    };
}
function observationOfMeasurement(record, source) {
    const { durations: rawDurations, lossClass, coverage, refs, ...rest } = record;
    const durations = rawDurations ?? [];
    const effectiveCoverage = coverage ?? (durations.length === 0 ? 0 : undefined);
    return {
        ...rest,
        source,
        lossClass: lossClass ?? source,
        durations,
        ...(effectiveCoverage === undefined ? {} : { coverage: effectiveCoverage }),
        refs: [...(refs ?? []), `${source}:measurement`],
    };
}
function measurementSource(name, reader) {
    return {
        name,
        required: false,
        async read(query) {
            if (reader === undefined) {
                return unavailable(`${name} evidence API is not configured`);
            }
            const records = await reader(query);
            if (records === undefined) {
                return unavailable(`${name} evidence is unavailable for this window`);
            }
            return {
                ok: true,
                observations: records.map((record) => observationOfMeasurement(record, name)),
            };
        },
    };
}
/** Build the seven read-only adapters from injected production APIs. */
export function createPerformanceSources(apis) {
    const sessions = {
        name: 'sessions',
        required: true,
        async read(query) {
            const api = apis.projectEvidence;
            if (api === undefined) {
                return unavailable('project session evidence API is not configured', 'Enable the observability evidence service and restart the Host before the performance job runs');
            }
            const result = await api.collectProjectEvidence({
                root: query.root,
                from: query.from,
                to: query.to,
                ...(query.exclude.length === 0 ? {} : { exclude: query.exclude }),
            });
            if (!result.ok) {
                return unavailable(`project session evidence refused: ${result.reason}`, result.remedy);
            }
            const evidence = result.evidence;
            const episodes = evidence.episodes;
            const base = {
                component: 'sessions',
                lossClass: 'session-activity',
                mechanism: 'episode-duration',
                source: 'sessions',
                occurrences: evidence.durationMinutes.n,
                samples: evidence.sessions,
                coverage: evidence.coverage.coverage,
                refs: ['sessions:episodes', 'sessions:coverage', 'sessions:durationMinutes'],
            };
            return {
                ok: true,
                observations: [
                    {
                        ...base,
                        id: 'sessions:episode-duration',
                        durations: episodes.map((episode) => episode.durationMs),
                    },
                    {
                        ...base,
                        id: 'sessions:episode-active',
                        mechanism: 'episode-active-duration',
                        durations: episodes.map((episode) => episode.activeMs),
                        refs: ['sessions:episodes', 'sessions:coverage', 'sessions:activeMinutes'],
                    },
                ],
            };
        },
    };
    const workflows = {
        name: 'workflows',
        required: false,
        async read(query) {
            const reader = apis.workflowPhases;
            if (reader === undefined)
                return unavailable('workflow phase evidence API is not configured');
            const records = await reader(query);
            if (records === undefined)
                return unavailable('workflow phase evidence is unavailable');
            return { ok: true, observations: records.map(observationOfPhase) };
        },
    };
    const reviews = {
        name: 'reviews',
        required: false,
        async read(query) {
            const reader = apis.reviewRecords;
            if (reader === undefined)
                return unavailable('review evidence API is not configured');
            const records = await reader(query);
            if (records === undefined)
                return unavailable('review evidence is unavailable');
            return { ok: true, observations: records.map(reviewCompletionObservation) };
        },
    };
    return [
        sessions,
        workflows,
        reviews,
        measurementSource('builds', apis.buildMeasurements),
        measurementSource('tests', apis.testMeasurements),
        measurementSource('ci', apis.ciTimings),
        measurementSource('interactions', apis.interactionEvidence),
    ];
}
