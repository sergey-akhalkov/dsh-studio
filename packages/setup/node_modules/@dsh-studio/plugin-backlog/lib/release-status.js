import { isDeepStrictEqual } from 'node:util';
import { appTokenEnv } from './github.js';
import { ensureReleaseIncident, incidentMarker, releaseIdentityOf, } from './release-incident.js';
import { markdownProseLines } from './release-markdown.js';
import { releaseMonitorDecision } from './release-monitor.js';
import { readReleaseState, releaseRunIdProblem, updateReleaseState, writeReleaseReport, } from './release-state.js';
/**
 * Read-only reconciliation of a release against remote evidence, and the
 * durable status update built on it.
 *
 * `observeRelease` reads remote `main`, tags, GitHub Releases, workflow runs,
 * and issue states without writing anything. `statusRelease` persists the
 * reconciled phase and, when an incident condition holds, ensures the single
 * GitHub App escalation exists. Status never moves a tag, bumps a version,
 * publishes a release, or closes an issue.
 */
const SHA = /^[0-9a-f]{40}$/u;
const STABLE_TAG = /^v\d+\.\d+\.\d+$/u;
const VERSION = /^\d+\.\d+\.\d+$/u;
const FAILED_CONCLUSIONS = new Set([
    'failure',
    'cancelled',
    'timed_out',
    'startup_failure',
    'action_required',
]);
const RECOVERY_TITLE = /^release recovery ([0-9a-f]{40}) (release|close-issues|publish)$/u;
const RECOVERY_RUN_JQ = '{total_count: .total_count, workflow_runs: [.workflow_runs[] | {id, status, conclusion, html_url, display_title, event, head_sha, name, run_attempt, created_at}]}';
const RECOVERY_PAGE_SIZE = 100;
const RECOVERY_MAX_PAGES = 1000;
const STATUS_PAGE_SIZE = 100;
const STATUS_MAX_PAGES = 1000;
const CLOSEOUT_CONTEXT = 'dsh-studio/closeout';
function fail(message) {
    throw new Error(`backlog release status: ${message}`);
}
function firstLine(text) {
    return text.trim().split('\n')[0]?.trim() ?? '';
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function workflowRunFrom(value) {
    const status = typeof value.status === 'string' ? value.status : undefined;
    const conclusionRaw = value.conclusion;
    const conclusion = typeof conclusionRaw === 'string'
        ? conclusionRaw === ''
            ? null
            : conclusionRaw
        : conclusionRaw === null
            ? null
            : undefined;
    const id = typeof value.databaseId === 'number' || typeof value.databaseId === 'string'
        ? value.databaseId
        : undefined;
    if (status === undefined && conclusion === undefined && id === undefined)
        return undefined;
    return {
        ...(id === undefined ? {} : { id }),
        ...(typeof value.url === 'string' ? { url: value.url } : {}),
        ...(typeof value.name === 'string' ? { name: value.name } : {}),
        ...(status === undefined ? {} : { status }),
        ...(conclusion === undefined ? {} : { conclusion }),
        ...(typeof value.createdAt === 'string' ? { createdAt: value.createdAt } : {}),
    };
}
function runNumericId(entry) {
    const id = entry.databaseId ?? entry.id;
    const value = typeof id === 'number' ? id : typeof id === 'string' && /^\d+$/u.test(id) ? Number(id) : NaN;
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
function runCreatedAt(entry) {
    const raw = entry.createdAt ?? entry.created_at;
    if (typeof raw !== 'string')
        return undefined;
    const at = Date.parse(raw);
    return Number.isNaN(at) ? undefined : at;
}
function runAttempt(entry) {
    const raw = entry.attempt ?? entry.run_attempt;
    const value = typeof raw === 'number'
        ? raw
        : typeof raw === 'string' && /^[1-9]\d*$/u.test(raw)
            ? Number(raw)
            : NaN;
    return Number.isSafeInteger(value) && value >= 1 ? value : 1;
}
function jobsOf(payload) {
    return Array.isArray(payload)
        ? payload
        : isRecord(payload) && Array.isArray(payload.jobs)
            ? payload.jobs
            : undefined;
}
function closeoutJobOutcome(payload) {
    const jobs = jobsOf(payload);
    if (jobs === undefined)
        return undefined;
    return jobs.some((job) => isRecord(job) &&
        job.name === 'close-issues' &&
        job.conclusion === 'success' &&
        (job.status === undefined || job.status === 'completed'))
        ? 'success'
        : 'none';
}
function attemptFailureDetected(payload) {
    if (isRecord(payload) &&
        typeof payload.conclusion === 'string' &&
        FAILED_CONCLUSIONS.has(payload.conclusion)) {
        return true;
    }
    const jobs = jobsOf(payload);
    if (jobs === undefined)
        return false;
    return jobs.some((job) => isRecord(job) &&
        typeof job.conclusion === 'string' &&
        FAILED_CONCLUSIONS.has(job.conclusion) &&
        (job.status === undefined || job.status === 'completed'));
}
/** Read one run's close-issues job outcome across every attempt, newest first. */
async function runCloseoutEvidence(input) {
    if (input.run === undefined)
        return { status: 'not_completed' };
    const id = runNumericId(input.run);
    if (id === undefined) {
        return { status: 'unavailable', reason: 'a release workflow run has no readable run id' };
    }
    const latestAttempt = runAttempt(input.run);
    let unavailable;
    let failureObserved = false;
    for (let attempt = latestAttempt; attempt >= 1; attempt -= 1) {
        const args = ['run', 'view', String(id)];
        if (latestAttempt > 1)
            args.push('--attempt', String(attempt));
        args.push('--json', 'status,conclusion,jobs');
        const viewed = await input.gh.run('gh', args, input.options);
        if (viewed.exitCode !== 0 || viewed.timedOut === true) {
            unavailable ??= `the close-issues job evidence for run ${String(id)} attempt ${String(attempt)} could not be read${viewed.timedOut === true ? ' (timed out)' : ''}: ${firstLine(viewed.stderr) || `exit ${String(viewed.exitCode)}`}`;
            continue;
        }
        let parsed;
        try {
            parsed = JSON.parse(viewed.stdout);
        }
        catch {
            unavailable ??= `the close-issues job evidence for run ${String(id)} attempt ${String(attempt)} returned unreadable JSON`;
            continue;
        }
        if (attemptFailureDetected(parsed))
            failureObserved = true;
        const outcome = closeoutJobOutcome(parsed);
        if (outcome === 'success')
            return { status: 'confirmed' };
        if (outcome === undefined) {
            unavailable ??= `the close-issues job evidence for run ${String(id)} attempt ${String(attempt)} returned no job list`;
        }
    }
    return unavailable === undefined
        ? { status: 'not_completed', ...(failureObserved ? { failureObserved: true } : {}) }
        : {
            status: 'unavailable',
            reason: unavailable,
            ...(failureObserved ? { failureObserved: true } : {}),
        };
}
/** Whether one workflow run is ordered after another; unreadable order never confirms a recovery. */
function runLaterThan(candidate, original) {
    const candidateId = runNumericId(candidate);
    const originalId = runNumericId(original);
    if (candidateId !== undefined && originalId !== undefined)
        return candidateId > originalId;
    const candidateAt = runCreatedAt(candidate);
    const originalAt = runCreatedAt(original);
    if (candidateAt !== undefined && originalAt !== undefined)
        return candidateAt > originalAt;
    return false;
}
function runAtOrBefore(candidate, original) {
    const candidateId = runNumericId(candidate);
    const originalId = runNumericId(original);
    if (candidateId !== undefined && originalId !== undefined)
        return candidateId <= originalId;
    const candidateAt = runCreatedAt(candidate);
    const originalAt = runCreatedAt(original);
    if (candidateAt !== undefined && originalAt !== undefined)
        return candidateAt <= originalAt;
    return false;
}
function normalizeRecoveryRun(entry) {
    return {
        ...entry,
        ...(entry.id !== undefined && entry.databaseId === undefined ? { databaseId: entry.id } : {}),
        ...(typeof entry.html_url === 'string' && entry.url === undefined
            ? { url: entry.html_url }
            : {}),
        ...(typeof entry.display_title === 'string' && entry.displayTitle === undefined
            ? { displayTitle: entry.display_title }
            : {}),
        ...(typeof entry.head_sha === 'string' && entry.headSha === undefined
            ? { headSha: entry.head_sha }
            : {}),
        ...(typeof entry.created_at === 'string' && entry.createdAt === undefined
            ? { createdAt: entry.created_at }
            : {}),
        ...(entry.run_attempt !== undefined && entry.attempt === undefined
            ? { attempt: entry.run_attempt }
            : {}),
    };
}
async function readCloseoutCommitStatus(input) {
    const repository = input.repository !== '' ? input.repository : '{owner}/{repo}';
    let failureCreatedAt;
    for (let page = 1;; page += 1) {
        if (page > STATUS_MAX_PAGES) {
            return {
                kind: 'unavailable',
                reason: `the closeout commit statuses for ${input.commit} exceeded ${String(STATUS_MAX_PAGES * STATUS_PAGE_SIZE)} statuses before a closeout success could be ruled out`,
            };
        }
        const endpoint = `repos/${repository}/commits/${input.commit}/statuses?per_page=${String(STATUS_PAGE_SIZE)}&page=${String(page)}`;
        const listed = await input.gh.run('gh', ['api', endpoint], input.options);
        if (listed.exitCode !== 0 || listed.timedOut === true) {
            return {
                kind: 'unavailable',
                reason: `the closeout commit statuses for ${input.commit} could not be read${listed.timedOut === true ? ' (timed out)' : ''}: ${firstLine(listed.stderr) || `exit ${String(listed.exitCode)}`}`,
            };
        }
        let parsed;
        try {
            parsed = JSON.parse(listed.stdout);
        }
        catch {
            return {
                kind: 'unavailable',
                reason: `the closeout commit statuses for ${input.commit} returned unreadable JSON`,
            };
        }
        if (!Array.isArray(parsed)) {
            return {
                kind: 'unavailable',
                reason: `the closeout commit statuses for ${input.commit} returned no status list`,
            };
        }
        for (const entry of parsed) {
            if (!isRecord(entry)) {
                return {
                    kind: 'unavailable',
                    reason: `the closeout commit statuses for ${input.commit} returned a malformed status entry`,
                };
            }
            if (entry.context !== CLOSEOUT_CONTEXT)
                continue;
            // Success is irreversible: keep scanning older pages for it past newer failures.
            if (entry.state === 'success')
                return { kind: 'success' };
            if (entry.state === 'failure') {
                const raw = entry.created_at ?? entry.createdAt;
                if (typeof raw !== 'string' || Number.isNaN(Date.parse(raw))) {
                    return {
                        kind: 'unavailable',
                        reason: `the closeout commit statuses for ${input.commit} returned a closeout failure without a readable timestamp`,
                    };
                }
                failureCreatedAt ??= raw;
            }
        }
        if (parsed.length < STATUS_PAGE_SIZE) {
            return failureCreatedAt === undefined
                ? { kind: 'none' }
                : { kind: 'failure', createdAt: failureCreatedAt };
        }
    }
}
async function readRecoveryPage(input) {
    const repository = input.repository !== '' ? input.repository : '{owner}/{repo}';
    const endpoint = `repos/${repository}/actions/workflows/release.yml/runs?event=workflow_dispatch&per_page=${String(RECOVERY_PAGE_SIZE)}&page=${String(input.page)}`;
    const listed = await input.gh.run('gh', ['api', endpoint, '--jq', RECOVERY_RUN_JQ], input.options);
    if (listed.exitCode !== 0 || listed.timedOut === true) {
        return {
            ok: false,
            reason: `the release workflow workflow_dispatch runs for ${input.commit} could not be read${listed.timedOut === true ? ' (timed out)' : ''}: ${firstLine(listed.stderr) || `exit ${String(listed.exitCode)}`}`,
        };
    }
    let parsed;
    try {
        parsed = JSON.parse(listed.stdout);
    }
    catch {
        return {
            ok: false,
            reason: `the release workflow workflow_dispatch runs for ${input.commit} returned unreadable JSON`,
        };
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.workflow_runs)) {
        return {
            ok: false,
            reason: `the release workflow workflow_dispatch runs for ${input.commit} returned no run list`,
        };
    }
    const total = parsed.total_count;
    if (total !== undefined &&
        (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0)) {
        return {
            ok: false,
            reason: `the release workflow workflow_dispatch runs for ${input.commit} returned an invalid total count`,
        };
    }
    return {
        ok: true,
        runs: parsed.workflow_runs,
        ...(total === undefined ? {} : { totalCount: total }),
    };
}
function parseIssueNumberList(raw) {
    const tokens = raw === '' ? [] : raw.split(',').map((token) => token.trim());
    const issues = [];
    let previous = 0;
    for (const token of tokens) {
        if (!/^[1-9]\d*$/u.test(token))
            return undefined;
        const issue = Number(token);
        if (!Number.isSafeInteger(issue) || issue <= previous)
            return undefined;
        previous = issue;
        issues.push(issue);
    }
    return issues.length === 0 ? undefined : issues;
}
/** Parse the trailers of one release commit message; the three release identity trailers must be present. */
function releaseTrailers(body) {
    const field = (name) => {
        for (const line of body.split(/\r?\n/u)) {
            const match = new RegExp(`^${name}:[ \\t]*(.+)$`, 'u').exec(line.trim());
            if (match?.[1] !== undefined)
                return match[1].trim();
        }
        return undefined;
    };
    const version = field('Backlog-Release');
    const baselineTag = field('Release-Base');
    const head = field('Release-Head');
    const occurrence = field('Backlog-Occurrence');
    const excludedRaw = field('Release-Excluded-Issues');
    if (version === undefined || baselineTag === undefined || head === undefined)
        return undefined;
    if (!VERSION.test(version) || !STABLE_TAG.test(baselineTag) || !SHA.test(head))
        return undefined;
    if (occurrence !== undefined) {
        const parsed = /^\d{4}-\d{2}-\d{2}$/u.test(occurrence)
            ? new Date(`${occurrence}T00:00:00Z`)
            : undefined;
        if (parsed === undefined ||
            Number.isNaN(parsed.getTime()) ||
            parsed.toISOString().slice(0, 10) !== occurrence) {
            return undefined;
        }
    }
    let excludedIssues;
    if (excludedRaw !== undefined) {
        const parsed = parseIssueNumberList(excludedRaw);
        if (parsed === undefined)
            return undefined;
        excludedIssues = parsed;
    }
    return {
        version,
        baselineTag,
        head,
        ...(occurrence === undefined ? {} : { occurrence }),
        ...(excludedIssues === undefined ? {} : { excludedIssues }),
    };
}
function logRecords(text) {
    const records = [];
    for (const record of text.split('\u001e')) {
        const trimmed = record.replace(/^\n+/u, '');
        if (trimmed.trim() === '')
            continue;
        const separator = trimmed.indexOf('\u001f');
        if (separator === -1)
            continue;
        records.push({ sha: trimmed.slice(0, separator), body: trimmed.slice(separator + 1) });
    }
    return records;
}
/**
 * The canonical completed issues of one verified release window, read from the commit.
 * Keep the standalone `Fixes` rule in step with `scripts/lib/release-window.ts`.
 */
async function canonicalIssuesOf(input) {
    const log = await input.git.run('git', [
        'log',
        '--diff-filter=A',
        '--name-only',
        '--format=',
        `${input.baselineTag}..${input.sha}`,
        '--',
        'openspec/changes/archive/',
    ], input.options);
    if (log.exitCode !== 0) {
        fail(`the archived proposals of the release window could not be read${log.timedOut === true ? ' (timed out)' : ''}: ${firstLine(log.stderr)}`);
    }
    const directories = new Set();
    for (const line of log.stdout.split(/\r?\n/u)) {
        const match = /^openspec\/changes\/archive\/([^/]+)\/proposal\.md$/u.exec(line.trim());
        if (match?.[1] !== undefined)
            directories.add(match[1]);
    }
    const issues = new Set();
    for (const directory of [...directories].sort()) {
        const shown = await input.git.run('git', ['show', `${input.sha}:openspec/changes/archive/${directory}/proposal.md`], input.options);
        if (shown.exitCode !== 0) {
            fail(`the archived proposal ${directory} could not be read: ${firstLine(shown.stderr)}`);
        }
        for (const line of markdownProseLines(shown.stdout)) {
            const issue = /^Fixes #(\d+)$/u.exec(line)?.[1];
            if (issue !== undefined)
                issues.add(Number(issue));
        }
    }
    return [...issues].sort((left, right) => left - right);
}
/**
 * Recover a pending release identity from a verified release commit on
 * `origin/main` when the local state is missing.
 */
async function reconstructState(input) {
    const options = {
        cwd: input.root,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    };
    const log = await input.git.run('git', ['log', 'origin/main', '--grep=^release: ', '--format=%H%x1f%B%x1e'], options);
    if (log.exitCode !== 0) {
        fail(`the release history of origin/main could not be read: ${firstLine(log.stderr)}`);
    }
    for (const record of logRecords(log.stdout)) {
        if (!SHA.test(record.sha))
            continue;
        const trailers = releaseTrailers(record.body);
        if (trailers === undefined)
            continue;
        const shown = await input.git.run('git', ['show', `${record.sha}:package.json`], options);
        if (shown.exitCode !== 0) {
            fail(`the manifest of detected release commit ${record.sha} could not be read${shown.timedOut === true ? ' (timed out)' : ''}: ${firstLine(shown.stderr)}`);
        }
        let version = '';
        try {
            const parsed = JSON.parse(shown.stdout);
            version = isRecord(parsed) && typeof parsed.version === 'string' ? parsed.version : '';
        }
        catch {
            continue;
        }
        if (version !== trailers.version)
            continue;
        const parents = await input.git.run('git', ['rev-list', '--parents', '-n', '1', record.sha], options);
        if (parents.exitCode !== 0) {
            fail(`the parents of detected release commit ${record.sha} could not be read: ${firstLine(parents.stderr)}`);
        }
        const ids = parents.stdout
            .trim()
            .split(/\s+/u)
            .filter((value) => value !== '');
        if (ids.length !== 2 || ids[0] !== record.sha || ids[1] !== trailers.head) {
            continue;
        }
        const tree = await input.git.run('git', ['rev-parse', `${record.sha}^{tree}`], options);
        if (tree.exitCode !== 0) {
            fail(`the tree of detected release commit ${record.sha} could not be read: ${firstLine(tree.stderr)}`);
        }
        const treeSha = tree.stdout.trim();
        if (!SHA.test(treeSha))
            continue;
        const base = await input.git.run('git', ['rev-parse', '--verify', `refs/tags/${trailers.baselineTag}^{commit}`], options);
        if (base.exitCode !== 0) {
            fail(`the baseline tag ${trailers.baselineTag} of detected release commit ${record.sha} could not be read: ${firstLine(base.stderr)}`);
        }
        const canonicalIssues = await canonicalIssuesOf({
            git: input.git,
            options,
            baselineTag: trailers.baselineTag,
            sha: trailers.head,
        });
        const excluded = new Set(trailers.excludedIssues ?? []);
        const expectedIssues = canonicalIssues.filter((issue) => !excluded.has(issue));
        const at = new Date(input.now).toISOString();
        return {
            schemaVersion: 1,
            repository: input.repository,
            occurrence: trailers.occurrence ?? 'recovered',
            runId: 'recovered',
            baseline: {
                tag: trailers.baselineTag,
                commit: base.stdout.trim(),
                version: trailers.baselineTag.slice(1),
            },
            head: trailers.head,
            version: trailers.version,
            expectedIssues,
            preparedCommit: record.sha,
            preparedTree: treeSha,
            phase: 'ci_pending',
            // The first confirmed observation of an accepted commit starts the
            // publication clock that the two-hour pending threshold reads.
            timestamps: { createdAt: at, updatedAt: at, phaseChangedAt: at, pushedAt: at },
        };
    }
    return undefined;
}
function withObservedPhase(state, phase, nowIso, extra) {
    const changed = state.phase !== phase;
    return {
        schemaVersion: 1,
        repository: state.repository,
        occurrence: state.occurrence,
        runId: state.runId,
        ...(state.baseline === undefined ? {} : { baseline: state.baseline }),
        head: state.head,
        version: state.version,
        expectedIssues: state.expectedIssues,
        ...(state.preparedCommit === undefined ? {} : { preparedCommit: state.preparedCommit }),
        ...(state.preparedTree === undefined ? {} : { preparedTree: state.preparedTree }),
        phase,
        ...((extra.workflowRun ?? state.workflowRun) === undefined
            ? {}
            : { workflowRun: extra.workflowRun ?? state.workflowRun }),
        ...(state.escalation === undefined ? {} : { escalation: state.escalation }),
        timestamps: {
            ...state.timestamps,
            updatedAt: nowIso,
            ...(changed ? { phaseChangedAt: nowIso } : {}),
        },
        ...(extra.lastErrorStage === undefined ? {} : { lastErrorStage: extra.lastErrorStage }),
        ...(extra.lastError === undefined ? {} : { lastError: extra.lastError }),
    };
}
/**
 * Reconcile one release against remote evidence without writing any state.
 */
export async function observeRelease(input) {
    const options = {
        cwd: input.root,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    };
    const fetched = await input.git.run('git', ['fetch', '--quiet', '--tags', 'origin', 'main'], options);
    if (fetched.exitCode !== 0) {
        fail(`remote main and tags could not be fetched: ${firstLine(fetched.stderr)}`);
    }
    const resolved = await input.git.run('git', ['rev-parse', 'origin/main'], options);
    const remoteMain = resolved.stdout.trim();
    if (resolved.exitCode !== 0 || !SHA.test(remoteMain)) {
        fail(`origin/main has no readable commit: ${firstLine(resolved.stderr)}`);
    }
    const nowMs = input.now ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const stored = input.state ?? (await readReleaseState(input.root));
    const savedRepository = stored?.repository.trim() ?? '';
    const repository = savedRepository !== '' ? savedRepository : (input.repository?.trim() ?? '');
    const state = stored === undefined
        ? await reconstructState({
            root: input.root,
            git: input.git,
            repository,
            head: remoteMain,
            now: nowMs,
            ...(input.signal === undefined ? {} : { signal: input.signal }),
        })
        : stored.repository === repository
            ? stored
            : { ...stored, repository };
    if (state === undefined) {
        return {
            found: false,
            phase: 'none',
            reason: 'no local release state and no verified release commit on origin/main',
            head: remoteMain,
            uncertain: [],
        };
    }
    if (state.preparedCommit === undefined &&
        (state.phase === 'no_changes' ||
            state.phase === 'deferred' ||
            state.phase === 'blocked' ||
            state.phase === 'failed')) {
        return {
            found: true,
            phase: state.phase,
            reason: state.lastError ??
                (state.phase === 'failed'
                    ? 'the release failed before a release commit was created'
                    : `the release concluded as ${state.phase}`),
            head: remoteMain,
            ...(state.workflowRun === undefined ? {} : { workflowRun: state.workflowRun }),
            uncertain: [],
            state,
        };
    }
    const uncertain = [];
    const commit = state.preparedCommit;
    const version = state.version;
    const tagName = `v${version}`;
    const tagRead = await input.git.run('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tagName}^{commit}`], options);
    const tagTarget = tagRead.exitCode === 0 ? tagRead.stdout.trim() : undefined;
    const tag = tagTarget === undefined
        ? { name: tagName, exists: false }
        : tagTarget !== commit
            ? { name: tagName, exists: true, target: tagTarget, conflict: true }
            : { name: tagName, exists: true, target: tagTarget };
    if (tag.conflict === true) {
        const reason = `the release tag ${tagName} points to ${tagTarget ?? 'another commit'}, not the intended release commit ${commit ?? 'unknown'}; the tag is never moved`;
        const next = withObservedPhase(state, 'blocked', nowIso, {
            lastErrorStage: 'tag-conflict',
            lastError: reason,
        });
        return {
            found: true,
            phase: 'blocked',
            reason,
            head: remoteMain,
            tag,
            incident: 'tag-conflict',
            uncertain,
            state: next,
        };
    }
    const ghOptions = {
        cwd: input.root,
        env: appTokenEnv(input.token),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    };
    let commitStatus = { kind: 'none' };
    if (commit !== undefined) {
        commitStatus = await readCloseoutCommitStatus({
            gh: input.gh,
            options: ghOptions,
            repository,
            commit,
        });
        if (commitStatus.kind === 'unavailable')
            uncertain.push('workflow');
    }
    let release = { exists: false };
    const viewed = await input.gh.run('gh', ['release', 'view', tagName, '--json', 'tagName,url,isDraft'], ghOptions);
    if (viewed.exitCode === 0) {
        try {
            const parsed = JSON.parse(viewed.stdout);
            if (isRecord(parsed) && parsed.tagName === tagName && typeof parsed.isDraft === 'boolean') {
                const exists = parsed.isDraft !== true;
                release = {
                    exists,
                    ...(typeof parsed.url === 'string' ? { url: parsed.url } : {}),
                };
            }
            else {
                release = { exists: false, uncertain: true };
                uncertain.push('release');
            }
        }
        catch {
            release = { exists: false, uncertain: true };
            uncertain.push('release');
        }
    }
    else if (!/not found|no release|404/iu.test(`${viewed.stderr}\n${viewed.stdout}`)) {
        release = { exists: false, uncertain: true };
        uncertain.push('release');
    }
    let workflowRun;
    let originalPushRun;
    if (commit !== undefined) {
        const runs = await input.gh.run('gh', [
            'run',
            'list',
            '--workflow',
            'release.yml',
            '--event',
            'push',
            '--commit',
            commit,
            '--limit',
            '10',
            '--json',
            'databaseId,status,conclusion,url,name,headSha,displayTitle,event,createdAt,attempt',
        ], ghOptions);
        if (runs.exitCode !== 0) {
            uncertain.push('workflow');
        }
        else {
            try {
                const parsed = JSON.parse(runs.stdout);
                if (Array.isArray(parsed)) {
                    for (const entry of parsed.filter(isRecord)) {
                        if (entry.event !== 'push' || entry.headSha !== commit)
                            continue;
                        const candidate = workflowRunFrom(entry);
                        if (candidate === undefined)
                            continue;
                        if (originalPushRun === undefined || runLaterThan(entry, originalPushRun)) {
                            originalPushRun = entry;
                            workflowRun = candidate;
                        }
                    }
                }
                else {
                    uncertain.push('workflow');
                }
            }
            catch {
                uncertain.push('workflow');
            }
        }
    }
    const pushWorkflowRun = workflowRun;
    const statusCloseoutConfirmed = commitStatus.kind === 'success';
    const originalCloseoutEvidence = statusCloseoutConfirmed
        ? { status: 'confirmed' }
        : await runCloseoutEvidence({
            gh: input.gh,
            options: ghOptions,
            run: originalPushRun,
        });
    const originalAttemptFailed = originalCloseoutEvidence.status !== 'confirmed' &&
        originalCloseoutEvidence.failureObserved === true;
    const persistedFailureRun = state.workflowRun?.conclusion != null && FAILED_CONCLUSIONS.has(state.workflowRun.conclusion)
        ? state.workflowRun
        : undefined;
    // A saved failed push run is still a boundary when the current push-run list omits it.
    const savedFailureBoundary = state.phase === 'completed' || persistedFailureRun === undefined
        ? undefined
        : { ...persistedFailureRun };
    let recoveryBoundary = savedFailureBoundary ?? originalPushRun;
    if (savedFailureBoundary !== undefined &&
        originalPushRun !== undefined &&
        runLaterThan(originalPushRun, savedFailureBoundary)) {
        recoveryBoundary = originalPushRun;
    }
    if (commitStatus.kind === 'failure') {
        const statusBoundary = { createdAt: commitStatus.createdAt };
        const statusAt = runCreatedAt(statusBoundary);
        const currentAt = recoveryBoundary === undefined ? undefined : runCreatedAt(recoveryBoundary);
        if (recoveryBoundary === undefined ||
            currentAt === undefined ||
            (statusAt !== undefined && statusAt > currentAt)) {
            recoveryBoundary = statusBoundary;
        }
    }
    let closeoutEvidence = originalCloseoutEvidence;
    let chosenRecovery;
    let recoveryHistoryUnavailable;
    if (commit !== undefined &&
        !statusCloseoutConfirmed &&
        (workflowRun?.conclusion !== 'success' || closeoutEvidence.status !== 'confirmed')) {
        let fetched = 0;
        for (let page = 1;; page += 1) {
            if (page > RECOVERY_MAX_PAGES) {
                recoveryHistoryUnavailable = `the release workflow workflow_dispatch history for ${commit} exceeded ${String(RECOVERY_MAX_PAGES * RECOVERY_PAGE_SIZE)} runs before reaching the release boundary or closeout proof`;
                break;
            }
            const recovery = await readRecoveryPage({
                gh: input.gh,
                options: ghOptions,
                repository,
                commit,
                page,
            });
            if (!recovery.ok) {
                recoveryHistoryUnavailable = recovery.reason;
                break;
            }
            fetched += recovery.runs.length;
            let reachedBoundary = false;
            let proofConfirmed = false;
            let latestRecoveryDecided = false;
            for (const raw of recovery.runs) {
                if (!isRecord(raw)) {
                    recoveryHistoryUnavailable = `the release workflow workflow_dispatch history for ${commit} returned a malformed run entry`;
                    break;
                }
                const entry = normalizeRecoveryRun(raw);
                if (recoveryBoundary !== undefined) {
                    if (runAtOrBefore(entry, recoveryBoundary)) {
                        reachedBoundary = true;
                        break;
                    }
                    if (!runLaterThan(entry, recoveryBoundary))
                        continue;
                }
                if (entry.event !== 'workflow_dispatch' ||
                    entry.status !== 'completed' ||
                    entry.conclusion !== 'success' ||
                    typeof entry.displayTitle !== 'string') {
                    continue;
                }
                const match = RECOVERY_TITLE.exec(entry.displayTitle.trim());
                if (match === null || match[1] !== commit)
                    continue;
                const recovered = workflowRunFrom(entry);
                if (recovered === undefined)
                    continue;
                if (chosenRecovery === undefined || runLaterThan(entry, chosenRecovery)) {
                    chosenRecovery = entry;
                    workflowRun = recovered;
                }
                if (closeoutEvidence.status !== 'confirmed') {
                    const proof = await runCloseoutEvidence({
                        gh: input.gh,
                        options: ghOptions,
                        run: entry,
                    });
                    if (proof.status === 'confirmed') {
                        closeoutEvidence = proof;
                        proofConfirmed = true;
                        break;
                    }
                    if (closeoutEvidence.status === 'not_completed' && proof.status === 'unavailable') {
                        closeoutEvidence = proof;
                    }
                    // Without a failure boundary the latest verified recovery dispatch decides.
                    // With a boundary, keep scanning strictly later runs for confirmed closeout proof.
                    if (recoveryBoundary === undefined) {
                        latestRecoveryDecided = true;
                        break;
                    }
                }
            }
            if (recoveryHistoryUnavailable !== undefined)
                break;
            if (proofConfirmed || latestRecoveryDecided || reachedBoundary)
                break;
            if (recovery.totalCount !== undefined) {
                if (fetched > recovery.totalCount) {
                    recoveryHistoryUnavailable = `the release workflow workflow_dispatch history for ${commit} returned more runs than its total count`;
                    break;
                }
                if (fetched === recovery.totalCount)
                    break;
                if (recovery.runs.length < RECOVERY_PAGE_SIZE) {
                    recoveryHistoryUnavailable = `the release workflow workflow_dispatch history for ${commit} is truncated at ${String(fetched)} of ${String(recovery.totalCount)} runs before closeout proof`;
                    break;
                }
            }
            else if (recovery.runs.length < RECOVERY_PAGE_SIZE) {
                break;
            }
        }
        if (recoveryHistoryUnavailable !== undefined && closeoutEvidence.status !== 'confirmed') {
            closeoutEvidence = { status: 'unavailable', reason: recoveryHistoryUnavailable };
        }
    }
    if (closeoutEvidence.status === 'unavailable' && !uncertain.includes('workflow')) {
        uncertain.push('workflow');
    }
    // Closeout is proved by a close-issues job success in the original push run or
    // any verified recovery dispatch after the original push/failure boundary.
    const closeoutConfirmed = closeoutEvidence.status === 'confirmed';
    const attemptFailureRun = originalAttemptFailed && pushWorkflowRun !== undefined
        ? { ...pushWorkflowRun, conclusion: 'failure' }
        : undefined;
    const observedFailureRun = workflowRun?.conclusion != null && FAILED_CONCLUSIONS.has(workflowRun.conclusion)
        ? workflowRun
        : undefined;
    const statusFailureRun = commitStatus.kind === 'failure'
        ? { status: 'completed', conclusion: 'failure', createdAt: commitStatus.createdAt }
        : undefined;
    const failureRun = state.phase === 'completed' || closeoutConfirmed
        ? undefined
        : (observedFailureRun ??
            statusFailureRun ??
            (chosenRecovery !== undefined ? undefined : (persistedFailureRun ?? attemptFailureRun)));
    const pushFailureRun = pushWorkflowRun?.conclusion != null && FAILED_CONCLUSIONS.has(pushWorkflowRun.conclusion)
        ? pushWorkflowRun
        : undefined;
    let failureBoundaryRun = savedFailureBoundary;
    for (const candidate of [pushFailureRun, observedFailureRun, attemptFailureRun]) {
        if (candidate !== undefined &&
            (failureBoundaryRun === undefined ||
                runLaterThan({ ...candidate }, { ...failureBoundaryRun }))) {
            failureBoundaryRun = { ...candidate };
        }
    }
    const workflowForState = failureRun ?? workflowRun ?? state.workflowRun;
    // Keep a confirmed failure boundary in durable state until closeout is proved strictly after it.
    const workflowForPersistence = state.phase === 'completed' || closeoutConfirmed
        ? workflowForState
        : (failureBoundaryRun ?? workflowForState);
    const tagAtCommit = tag.exists && tag.conflict === undefined && tag.target === commit;
    // A confirmed failure escalates even while recovery history is unreadable.
    // A persisted closeout success survives an unreadable push-run list, while
    // tag, Release and ancestry consistency checks below still run.
    if (uncertain.length > 0 &&
        failureRun === undefined &&
        !(statusCloseoutConfirmed && uncertain.every((item) => item === 'workflow'))) {
        return {
            found: true,
            phase: state.phase,
            reason: `the remote GitHub state could not be confirmed (${uncertain.join(', ')}); keeping the last confirmed phase ${state.phase} until reconciliation succeeds`,
            head: remoteMain,
            tag,
            release,
            ...(workflowForState === undefined ? {} : { workflowRun: workflowForState }),
            uncertain,
            state,
        };
    }
    let contains = remoteMain === commit;
    if (!contains && commit !== undefined) {
        const ancestor = await input.git.run('git', ['merge-base', '--is-ancestor', commit, remoteMain], options);
        if (ancestor.exitCode === 0)
            contains = true;
        else if (ancestor.exitCode !== 1) {
            fail(`the ancestry of the intended release commit could not be checked: ${firstLine(ancestor.stderr)}`);
        }
    }
    if (tagAtCommit && !contains) {
        const reason = `the release tag ${tagName} points to ${commit ?? 'unknown'}, which is not on origin/main (${remoteMain.slice(0, 12)}); the release state is contradictory`;
        const next = withObservedPhase(state, 'blocked', nowIso, {
            workflowRun: workflowForPersistence,
            lastErrorStage: 'inconsistent',
            lastError: reason,
        });
        return {
            found: true,
            phase: 'blocked',
            reason,
            head: remoteMain,
            tag,
            release,
            ...(workflowForState === undefined ? {} : { workflowRun: workflowForState }),
            incident: 'inconsistent',
            uncertain,
            state: next,
        };
    }
    if (release.exists && !tagAtCommit) {
        const reason = `the GitHub Release ${tagName} exists but the tag does not point to the intended release commit ${commit ?? 'unknown'}; reconcile the release evidence`;
        const next = withObservedPhase(state, 'blocked', nowIso, {
            workflowRun: workflowForPersistence,
            lastErrorStage: 'inconsistent',
            lastError: reason,
        });
        return {
            found: true,
            phase: 'blocked',
            reason,
            head: remoteMain,
            tag,
            release,
            ...(workflowForState === undefined ? {} : { workflowRun: workflowForState }),
            incident: 'inconsistent',
            uncertain,
            state: next,
        };
    }
    if (failureRun !== undefined) {
        const reason = `the release workflow concluded ${failureRun.conclusion}${failureRun.url === undefined ? '' : ` (${failureRun.url})`}`;
        const failureRecoveryStage = release.uncertain === true
            ? undefined
            : release.exists
                ? 'close-issues'
                : tagAtCommit
                    ? 'release'
                    : 'publish';
        const next = withObservedPhase(state, 'failed', nowIso, {
            workflowRun: workflowForPersistence,
            lastErrorStage: 'ci',
            lastError: reason,
        });
        return {
            found: true,
            phase: 'failed',
            reason,
            head: remoteMain,
            tag,
            release,
            workflowRun: failureRun,
            ...(failureRecoveryStage === undefined ? {} : { recoveryStage: failureRecoveryStage }),
            incident: 'ci-failed',
            uncertain,
            state: next,
        };
    }
    if (release.exists) {
        const expected = [...state.expectedIssues];
        const open = [];
        const closed = [];
        const excluded = [];
        const issueUncertain = [];
        for (const issue of expected) {
            const shown = await input.gh.run('gh', ['issue', 'view', String(issue), '--json', 'number,state,labels'], ghOptions);
            if (shown.exitCode !== 0) {
                issueUncertain.push(issue);
                continue;
            }
            let parsed;
            try {
                parsed = JSON.parse(shown.stdout);
            }
            catch {
                issueUncertain.push(issue);
                continue;
            }
            if (!isRecord(parsed) || typeof parsed.state !== 'string') {
                issueUncertain.push(issue);
                continue;
            }
            const labels = Array.isArray(parsed.labels)
                ? parsed.labels.flatMap((label) => isRecord(label) && typeof label.name === 'string' ? [label.name] : [])
                : [];
            const decision = labels.some((label) => label === 'wontfix' || label === 'invalid');
            if (decision)
                excluded.push(issue);
            else if (parsed.state === 'CLOSED')
                closed.push(issue);
            else
                open.push(issue);
        }
        const issues = {
            total: expected.length,
            closed: closed.length,
            open,
            excluded,
            uncertain: issueUncertain,
        };
        const complete = issueUncertain.length === 0 && open.length === 0;
        const alreadyCompleted = state.phase === 'completed' || closeoutConfirmed;
        const workflowSuccessConfirmed = workflowForState?.conclusion === 'success' &&
            (workflowForState.status === undefined || workflowForState.status === 'completed');
        const ciConfirmed = workflowSuccessConfirmed;
        const closeoutUnconfirmed = workflowSuccessConfirmed && !closeoutConfirmed;
        const phase = alreadyCompleted
            ? 'completed'
            : closeoutUnconfirmed
                ? 'closing_issues'
                : complete && ciConfirmed
                    ? 'completed'
                    : complete
                        ? 'published'
                        : 'closing_issues';
        const reason = alreadyCompleted
            ? complete
                ? `the release ${tagName} is already completed`
                : `the release ${tagName} is already completed; later issue changes do not reopen it`
            : closeoutUnconfirmed
                ? `the release ${tagName} is published; the close-issues job is not confirmed successful`
                : complete && ciConfirmed
                    ? `the release ${tagName} is published and every eligible issue is closed`
                    : complete
                        ? `the release ${tagName} is published; the release workflow is not confirmed successful yet`
                        : `the release ${tagName} is published; ${String(open.length + issueUncertain.length)} issue(s) still need completion`;
        const next = withObservedPhase(state, phase, nowIso, { workflowRun: workflowForPersistence });
        return {
            found: true,
            phase,
            reason,
            head: remoteMain,
            tag,
            release,
            ...(workflowForState === undefined ? {} : { workflowRun: workflowForState }),
            issues,
            ...(phase === 'closing_issues' ? { recoveryStage: 'close-issues' } : {}),
            uncertain,
            state: next,
        };
    }
    const accepted = tagAtCommit || contains;
    if (!accepted) {
        if (state.phase === 'failed' && commit !== undefined && workflowForState === undefined) {
            const reason = state.lastError ??
                `the release commit ${commit.slice(0, 12)} was rejected and never published; a new plan is required`;
            const next = withObservedPhase(state, 'failed', nowIso, {
                ...(state.lastErrorStage === undefined ? {} : { lastErrorStage: state.lastErrorStage }),
                ...(state.lastError === undefined ? {} : { lastError: state.lastError }),
            });
            return {
                found: true,
                phase: 'failed',
                reason,
                head: remoteMain,
                tag,
                release,
                uncertain,
                state: next,
            };
        }
        if ((state.phase === 'push_pending' || state.phase === 'prepared') &&
            state.head !== remoteMain &&
            workflowForState === undefined) {
            const reason = `remote main advanced to ${remoteMain.slice(0, 12)} without the prepared release commit ${commit?.slice(0, 12) ?? 'unknown'}; the stale release attempt is retired and a new plan is required`;
            const next = withObservedPhase(state, 'failed', nowIso, {
                workflowRun: workflowForPersistence,
                lastErrorStage: 'push',
                lastError: reason,
            });
            return {
                found: true,
                phase: 'failed',
                reason,
                head: remoteMain,
                tag,
                release,
                ...(workflowForState === undefined ? {} : { workflowRun: workflowForState }),
                uncertain,
                state: next,
            };
        }
        if (state.phase === 'push_pending' || state.phase === 'prepared' || state.phase === 'planned') {
            const phase = state.phase;
            const reason = phase === 'prepared'
                ? 'the prepared release commit is still local; it has not been pushed'
                : phase === 'planned'
                    ? 'the release is planned but not prepared'
                    : `the release stays push_pending: origin/main is at ${remoteMain.slice(0, 12)} and does not carry the release commit`;
            const next = withObservedPhase(state, phase, nowIso, { workflowRun: workflowForPersistence });
            return {
                found: true,
                phase,
                reason,
                head: remoteMain,
                tag,
                release,
                ...(workflowForState === undefined ? {} : { workflowRun: workflowForState }),
                uncertain,
                state: next,
            };
        }
        const reason = `the release commit ${commit ?? 'unknown'} is not on origin/main (${remoteMain.slice(0, 12)}) and no release tag exists; reconcile the release state`;
        const next = withObservedPhase(state, 'failed', nowIso, {
            workflowRun: workflowForPersistence,
            lastErrorStage: 'inconsistent',
            lastError: reason,
        });
        return {
            found: true,
            phase: 'failed',
            reason,
            head: remoteMain,
            tag,
            release,
            ...(workflowForState === undefined ? {} : { workflowRun: workflowForState }),
            incident: 'inconsistent',
            uncertain,
            state: next,
        };
    }
    const recoveryStage = tagAtCommit ? 'release' : 'publish';
    const reason = tagAtCommit
        ? `the release tag ${tagName} points to the intended commit but the GitHub Release is missing; resume the release stage through the verified CI path`
        : `the release commit ${commit?.slice(0, 12) ?? 'unknown'} is on origin/main and awaits CI publication`;
    const phase = 'ci_pending';
    const next = withObservedPhase({ ...state, phase: state.phase === phase ? phase : state.phase }, phase, nowIso, { workflowRun: workflowForPersistence });
    return {
        found: true,
        phase,
        reason,
        head: remoteMain,
        tag,
        release,
        ...(workflowForState === undefined ? {} : { workflowRun: workflowForState }),
        recoveryStage,
        uncertain,
        state: next,
    };
}
/** Reconcile one release, persist its phase and report, and ensure one incident if needed. */
export async function statusRelease(input) {
    const requestedRunId = input.runId?.trim();
    if (requestedRunId !== undefined && requestedRunId !== '') {
        const runIdProblem = releaseRunIdProblem(requestedRunId, 'status');
        if (runIdProblem !== undefined)
            fail(runIdProblem);
    }
    const nowMs = input.now ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    let settled;
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const initial = await readReleaseState(input.root);
        const observation = await observeRelease({
            ...input,
            ...(initial === undefined ? {} : { state: initial }),
        });
        if (!observation.found || observation.state === undefined) {
            return {
                ok: true,
                found: false,
                phase: 'none',
                reason: observation.reason,
                observation,
            };
        }
        const observed = observation.state;
        let conflicted = false;
        const stored = await updateReleaseState(input.root, (current) => {
            if (!isDeepStrictEqual(current, initial)) {
                conflicted = true;
                return current;
            }
            return observed;
        });
        if (!conflicted) {
            settled = { observation, current: stored ?? observed };
            break;
        }
    }
    if (settled === undefined) {
        fail('the durable release state changed while status was observing it; retry reconciliation');
    }
    const { observation, current } = settled;
    const decision = releaseMonitorDecision(current, nowMs);
    let incident;
    let finalState = current;
    if (decision.decision === 'escalate') {
        const repository = current.repository.trim() !== '' ? current.repository : (input.repository?.trim() ?? '');
        const marker = incidentMarker(repository, releaseIdentityOf(current));
        const intended = await updateReleaseState(input.root, (latest) => {
            if (latest === undefined || latest.runId !== current.runId)
                return latest;
            const same = latest.escalation?.marker === marker;
            return {
                ...latest,
                escalation: {
                    ...(same && latest.escalation !== undefined ? latest.escalation : {}),
                    marker,
                    pending: true,
                    updatedAt: nowIso,
                },
            };
        });
        if (intended !== undefined)
            finalState = intended;
        incident = await ensureReleaseIncident({
            root: input.root,
            repository,
            state: intended ?? current,
            now: nowMs,
            token: input.token,
            gh: input.gh,
            ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        if (incident.status === 'created' ||
            incident.status === 'updated' ||
            incident.status === 'unchanged') {
            const escalation = {
                marker: incident.marker,
                issue: incident.issue,
                ...(incident.url === undefined ? {} : { url: incident.url }),
                pending: false,
                lastSubstantive: incident.substantive,
                updatedAt: nowIso,
            };
            const saved = await updateReleaseState(input.root, (latest) => latest === undefined || latest.runId !== current.runId ? latest : { ...latest, escalation });
            if (saved !== undefined)
                finalState = saved;
        }
        else {
            const escalation = {
                marker: incident.marker,
                ...(incident.issue === undefined
                    ? current.escalation?.issue === undefined
                        ? {}
                        : { issue: current.escalation.issue }
                    : { issue: incident.issue }),
                ...(incident.url === undefined
                    ? current.escalation?.url === undefined
                        ? {}
                        : { url: current.escalation.url }
                    : { url: incident.url }),
                pending: true,
                ...(current.escalation?.lastSubstantive === undefined
                    ? {}
                    : { lastSubstantive: current.escalation.lastSubstantive }),
                updatedAt: nowIso,
            };
            const saved = await updateReleaseState(input.root, (latest) => latest === undefined || latest.runId !== current.runId ? latest : { ...latest, escalation });
            if (saved !== undefined)
                finalState = saved;
        }
    }
    const reportRunId = `${requestedRunId || current.runId}-status`;
    await writeReleaseReport(input.root, reportRunId, {
        action: 'status',
        phase: finalState.phase,
        occurrence: finalState.occurrence,
        version: finalState.version,
        head: finalState.head,
        preparedCommit: finalState.preparedCommit,
        tag: observation.tag,
        release: observation.release,
        workflowRun: observation.workflowRun,
        issues: observation.issues,
        recoveryStage: observation.recoveryStage,
        uncertain: observation.uncertain,
        decision,
        incident: incident === undefined
            ? undefined
            : {
                status: incident.status,
                issue: incident.issue,
                url: incident.url,
                reason: incident.reason,
            },
    });
    return {
        ok: true,
        found: true,
        phase: finalState.phase,
        reason: observation.reason,
        observation,
        state: finalState,
        decision,
        ...(incident === undefined ? {} : { incident }),
    };
}
