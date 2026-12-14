import { buildEpisodes, clipIntervals, DEFAULT_IDLE_GAP_MINUTES, episodesOf, intervalLength, } from './episodes.js';
import { distribution, episodeWork, percentile, usageCoverage } from './metrics.js';
import { addDescendants, readSessions } from './reader.js';
import { normalizedPath, pathIsWithin } from './records.js';
/**
 * A project-scoped, read-only evidence source for internal integration.
 *
 * It reuses the trajectory reader and the episode, interval, distribution and
 * coverage calculations of the report, but never the report route, its cache,
 * or its configuration: a caller names one grounded project root and one
 * explicit half-open window, and receives bounded aggregates only.
 */
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** The fixed observation windows of the performance investigation. */
export const EVIDENCE_WINDOWS = ['current', 'previous', 'recent', 'historical'];
/** Whether a value is one of the accepted window selectors. */
export function isEvidenceWindow(value) {
    return typeof value === 'string' && EVIDENCE_WINDOWS.includes(value);
}
/**
 * The fixed window for one scheduled UTC instant: current `[T-24h, T)`,
 * previous `[T-48h, T-24h)`, recent `[T-7d, T)`, historical `[T-30d, T)`.
 */
export function evidenceWindow(label, instant) {
    switch (label) {
        case 'current':
            return { label, from: instant - DAY_MS, to: instant };
        case 'previous':
            return { label, from: instant - 2 * DAY_MS, to: instant - DAY_MS };
        case 'recent':
            return { label, from: instant - 7 * DAY_MS, to: instant };
        case 'historical':
            return { label, from: instant - 30 * DAY_MS, to: instant };
    }
}
/** How many episode samples one response carries; aggregates stay whole-window. */
export const EVIDENCE_EPISODE_LIMIT = 200;
/** The p50/p90/p95 of a value list, or unknown percentiles when it is empty. */
export function evidenceDistribution(values) {
    const { n, p50, p90 } = distribution(values);
    if (n === 0)
        return { n };
    return { n, p50, p90, p95: percentile(values, 0.95) };
}
/** The Cordis service name observability provides and backlog reads optionally. */
export const PROJECT_EVIDENCE_SERVICE = 'observabilityEvidence';
function refusal(reason, remedy) {
    return { ok: false, reason, remedy };
}
/**
 * Resolve the grounded project population: sessions recorded in the root or
 * beneath it, their descendants, then the caller's research exclusions and
 * their descendants removed. A refusal never falls back to every workspace.
 */
function resolveProjectScope(listed, rootInput, exclude) {
    if (rootInput.trim() === '') {
        return refusal('invalid root', 'Pass the absolute main-project root the backlog registry binds.');
    }
    // A drive-relative Windows path such as "D:" is not absolute; normalizedPath
    // would turn it into a root-like form and broaden the population.
    if (/^[A-Za-z]:(?:$|[^\\/])/u.test(rootInput.trim())) {
        return refusal('invalid root', 'Extend the root to an absolute path with its separators.');
    }
    const root = normalizedPath(rootInput);
    if (!root.startsWith('/')) {
        return refusal('invalid root', 'Extend the root to an absolute path.');
    }
    const ids = new Set();
    for (const record of listed) {
        const cwd = record.header.cwd;
        if (cwd === undefined || cwd.trim() === '')
            continue;
        if (pathIsWithin(normalizedPath(cwd), root))
            ids.add(record.header.id);
    }
    if (ids.size === 0) {
        return refusal('unrelated root', 'Bind the root the bootstrap registry names; no recorded session ran under that bound project root.');
    }
    addDescendants(listed, ids);
    const excludedSeeds = new Set(exclude.map((id) => id));
    addDescendants(listed, excludedSeeds);
    let excluded = 0;
    for (const id of excludedSeeds) {
        if (ids.delete(id))
            excluded += 1;
    }
    return { ok: true, scope: { root, ids, excluded } };
}
/** One episode's span inside the window, clipped and merged. */
function clippedSpanMs(episode, window) {
    return intervalLength(clipIntervals([{ from: episode.start, to: episode.end }], window.from, window.to));
}
/** Collect one project window through the existing reader and episode calculations. */
export async function collectProjectEvidence(options) {
    const { root, from, to } = options;
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) {
        return refusal('invalid window', 'Pass finite half-open bounds with from before to.');
    }
    const listed = await options.query.listSessions();
    const resolved = resolveProjectScope(listed, root, options.exclude ?? []);
    if (!resolved.ok)
        return resolved;
    const { scope } = resolved;
    const read = await readSessions({
        query: options.query,
        // Any wider range reads the grounded scope; the explicit window bounds it.
        range: 'day',
        now: to,
        window: { from, to },
        scope: scope.ids,
        ...(options.cache === undefined ? {} : { cache: options.cache }),
        ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
        ...(options.argumentFields === undefined ? {} : { argumentFields: options.argumentFields }),
    });
    const index = buildEpisodes(episodesOf(read.records, read.sessions), (options.idleGapMinutes ?? DEFAULT_IDLE_GAP_MINUTES) * 60_000);
    const window = { from, to };
    const allWork = index.episodes.map((episode) => episodeWork(episode, window));
    // Keep attributed child work inside the window even when the parent episode
    // ended before it; drop episodes that merely touch the window boundary with
    // only closing events and no active interval, child span, or child work.
    const boundaryClosers = new Set([
        'step/end',
        'turn/end',
        'tool/result',
        'turn/start',
    ]);
    const hasInWindowWork = (entry) => {
        if (clippedSpanMs(entry.episode, window) > 0)
            return true;
        if (entry.activeMs > 0 || entry.childRecords.length > 0 || entry.children.length > 0) {
            return true;
        }
        return entry.ownRecords.some((record) => record.time > from || !boundaryClosers.has(record.eventType));
    };
    const work = allWork
        .filter(hasInWindowWork)
        .sort((left, right) => right.episode.start - left.episode.start);
    const sessions = new Set();
    for (const record of read.records) {
        if (record.time >= from && record.time < to)
            sessions.add(record.sessionId);
    }
    const attributed = allWork.flatMap((entry) => [...entry.ownRecords, ...entry.childRecords]);
    const measuredUsage = work.filter((entry) => [...entry.ownRecords, ...entry.childRecords].some((record) => record.usage !== undefined));
    const evidence = {
        root: scope.root,
        window,
        sessions: sessions.size,
        excluded: scope.excluded,
        unlinkedChildren: index.unlinked.length,
        episodes: work.slice(0, EVIDENCE_EPISODE_LIMIT).map((entry) => ({
            id: entry.episode.id,
            sessionId: entry.episode.sessionId,
            start: entry.episode.start,
            end: entry.episode.end,
            durationMs: clippedSpanMs(entry.episode, window),
            activeMs: entry.activeMs,
            steps: entry.steps,
            toolCalls: entry.toolCalls,
            tokens: entry.usage.total,
            children: entry.children.length,
            outcome: entry.outcome,
            verified: entry.verified,
            failures: entry.failures,
        })),
        omittedEpisodes: Math.max(0, work.length - EVIDENCE_EPISODE_LIMIT),
        activeMinutes: evidenceDistribution(work.map((entry) => entry.activeMs / 60_000)),
        durationMinutes: evidenceDistribution(work
            .filter((entry) => clippedSpanMs(entry.episode, window) > 0)
            .map((entry) => clippedSpanMs(entry.episode, window) / 60_000)),
        tokensPerEpisode: evidenceDistribution(measuredUsage.map((entry) => entry.usage.total)),
        toolCallsPerEpisode: evidenceDistribution(work.map((entry) => entry.toolCalls)),
        coverage: usageCoverage(attributed, window),
    };
    return { ok: true, evidence };
}
