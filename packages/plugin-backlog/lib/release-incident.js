import { createHash } from 'node:crypto';
import { appTokenEnv } from './github.js';
import { sanitizePublicContent } from './publisher.js';
import { readReleaseState, redactReleaseSecrets } from './release-state.js';
import { withPublicationLock } from './state.js';
/**
 * One GitHub App escalation issue per unresolved release incident.
 *
 * The incident identity is a stable hidden marker derived from the repository
 * and the release identity (run, baseline tag, version, planned head). Before
 * creating anything the helper searches existing issues for that marker, so a
 * repeated check, a restart, or an uncertain create response never duplicates
 * the escalation. An existing incident is updated only when its substantive
 * state changes; an unreadable API leaves the escalation pending.
 */
export function releaseIdentityOf(state) {
    return `${state.baseline?.tag ?? 'untagged'}/${state.version}/${state.head}`;
}
/** The stable hidden marker of one repository's release incident. */
export function incidentMarker(repository, identity) {
    const repo = createHash('sha256').update(repository.trim()).digest('hex').slice(0, 16);
    const release = createHash('sha256').update(identity.trim()).digest('hex').slice(0, 16);
    return `<!-- dsh-studio:release-incident repo=${repo} release=${release} -->`;
}
/** The substantive state that may change an incident's public payload. */
export function releaseIncidentSignature(state) {
    return [
        state.phase,
        state.lastErrorStage ?? '',
        state.lastError ?? '',
        state.workflowRun?.status ?? '',
        state.workflowRun?.conclusion ?? '',
        state.preparedCommit ?? '',
        state.version,
    ].join('|');
}
function incidentBody(repository, state, marker) {
    const baseline = state.baseline === undefined
        ? 'not established'
        : `${state.baseline.tag} (${state.baseline.commit.slice(0, 12)}, version ${state.baseline.version})`;
    const stage = state.lastErrorStage ?? state.phase;
    const lines = [
        `Release incident for ${repository === '' ? 'this repository' : repository}: the automated release is ${state.phase}.`,
        '',
        `- Baseline: ${baseline}`,
        `- Intended version: ${state.version === '' ? 'not selected' : state.version}`,
        `- Affected stage: ${stage}`,
        `- Planned head: ${state.head}`,
        ...(state.preparedCommit === undefined ? [] : [`- Prepared commit: ${state.preparedCommit}`]),
        ...(state.workflowRun?.url === undefined ? [] : [`- Workflow run: ${state.workflowRun.url}`]),
        ...(state.lastError === undefined
            ? []
            : [`- Last error: ${redactReleaseSecrets(state.lastError).slice(0, 300)}`]),
        '',
        'Recovery: run `backlog_release status` to reconcile the release, then follow the recovery procedure in docs/releasing.md. Do not move an existing tag or bump the version again before reconciliation.',
        '',
        marker,
    ];
    return lines.join('\n');
}
function firstLine(text) {
    return text.trim().split('\n')[0]?.trim() ?? '';
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function parseJson(text) {
    try {
        return JSON.parse(text);
    }
    catch {
        return undefined;
    }
}
/**
 * Create or refresh the single escalation issue of one unresolved release
 * incident. The function never creates a second issue for the same marker.
 */
export async function ensureReleaseIncident(input) {
    const identity = releaseIdentityOf(input.state);
    const repository = input.repository.trim();
    const marker = incidentMarker(repository, identity);
    const incident = createHash('sha256')
        .update(`${repository}\n${identity}`)
        .digest('hex')
        .slice(0, 32);
    if (repository === '') {
        return {
            status: 'pending',
            marker,
            substantive: releaseIncidentSignature(input.state),
            reason: 'the target repository identity could not be confirmed; the escalation stays pending until a later reconciliation resolves it',
        };
    }
    // Public issue publication outlives slow GitHub calls under the same bound.
    return withPublicationLock(input.root, `release-incident-${incident}`, async () => {
        const latest = await readReleaseState(input.root).catch(() => undefined);
        const state = latest !== undefined &&
            latest.runId === input.state.runId &&
            latest.version === input.state.version &&
            latest.head === input.state.head
            ? {
                ...latest,
                ...(latest.escalation === undefined && input.state.escalation !== undefined
                    ? { escalation: input.state.escalation }
                    : {}),
            }
            : input.state;
        const substantive = releaseIncidentSignature(state);
        const options = {
            cwd: input.root,
            env: appTokenEnv(input.token),
            ...(input.signal === undefined ? {} : { signal: input.signal }),
        };
        const fullBody = incidentBody(repository, state, marker);
        let body = fullBody;
        const fullCheck = sanitizePublicContent(fullBody);
        if (!fullCheck.ok) {
            // The last error may carry a private path; keep the deterministic incident
            // payload without it rather than publishing the raw text.
            const withoutError = incidentBody(repository, { ...state, lastError: undefined }, marker);
            const retry = sanitizePublicContent(withoutError);
            if (!retry.ok) {
                return {
                    status: 'rejected',
                    marker,
                    substantive,
                    reason: `the release incident body was rejected by the public-content sanitizer (${retry.rule})`,
                };
            }
            body = withoutError;
        }
        const pendingList = (reason) => ({
            status: 'pending',
            marker,
            substantive,
            reason,
        });
        let existing;
        const savedIssue = state.escalation?.issue;
        if (typeof savedIssue === 'number' && Number.isSafeInteger(savedIssue) && savedIssue > 0) {
            const viewedSaved = await input.gh.run('gh', ['issue', 'view', String(savedIssue), '--json', 'number,body,url'], options);
            if (viewedSaved.exitCode === 0) {
                const parsedSaved = parseJson(viewedSaved.stdout);
                if (isRecord(parsedSaved) &&
                    parsedSaved.number === savedIssue &&
                    typeof parsedSaved.body === 'string' &&
                    parsedSaved.body.includes(marker)) {
                    existing = parsedSaved;
                }
            }
            else if (!/not found|no issue|404/iu.test(`${viewedSaved.stderr}\n${viewedSaved.stdout}`)) {
                return pendingList(`the saved release incident #${String(savedIssue)} could not be read: ${firstLine(viewedSaved.stderr)}; the escalation stays pending`);
            }
        }
        if (existing === undefined) {
            const apiPath = `repos/${repository}/issues?state=all&per_page=100`;
            const listed = await input.gh.run('gh', ['api', '--paginate', '--slurp', apiPath], options);
            if (listed.exitCode === 0) {
                const parsed = parseJson(listed.stdout);
                if (!Array.isArray(parsed)) {
                    return pendingList('the release incident search returned no issue list; the escalation stays pending');
                }
                const issues = [];
                for (const page of parsed) {
                    if (Array.isArray(page))
                        issues.push(...page);
                    else
                        issues.push(page);
                }
                existing = issues.find((entry) => isRecord(entry) &&
                    typeof entry.number === 'number' &&
                    typeof entry.body === 'string' &&
                    entry.body.includes(marker));
            }
            else {
                const fallback = await input.gh.run('gh', ['issue', 'list', '--state', 'all', '--limit', '100', '--json', 'number,body,url'], options);
                if (fallback.exitCode !== 0) {
                    return pendingList(`the release incident list could not be read: ${firstLine(fallback.stderr)}; the escalation stays pending`);
                }
                const parsed = parseJson(fallback.stdout);
                if (!Array.isArray(parsed)) {
                    return pendingList('the release incident list returned no issue list; the escalation stays pending');
                }
                if (parsed.length >= 100) {
                    return pendingList('the release incident search reached its page limit without confirming the marker; the escalation stays pending');
                }
                existing = parsed.find((entry) => isRecord(entry) &&
                    typeof entry.number === 'number' &&
                    typeof entry.body === 'string' &&
                    entry.body.includes(marker));
            }
        }
        if (existing !== undefined) {
            const issue = existing.number;
            const url = typeof existing.url === 'string'
                ? existing.url
                : typeof existing.html_url === 'string'
                    ? existing.html_url
                    : undefined;
            if (state.escalation?.issue === issue && state.escalation.lastSubstantive === substantive) {
                return {
                    status: 'unchanged',
                    marker,
                    issue,
                    ...(url === undefined ? {} : { url }),
                    substantive,
                };
            }
            if (existing.body === body) {
                return {
                    status: 'unchanged',
                    marker,
                    issue,
                    ...(url === undefined ? {} : { url }),
                    substantive,
                };
            }
            const edited = await input.gh.run('gh', ['issue', 'edit', String(issue), '--body', body], options);
            if (edited.exitCode !== 0) {
                return {
                    status: 'pending',
                    marker,
                    issue,
                    ...(url === undefined ? {} : { url }),
                    substantive,
                    reason: `the existing release incident #${String(issue)} could not be updated: ${firstLine(edited.stderr)}`,
                };
            }
            return {
                status: 'updated',
                marker,
                issue,
                ...(url === undefined ? {} : { url }),
                substantive,
            };
        }
        const title = `Release incident: v${state.version === '' ? 'unreleased' : state.version} ${state.lastErrorStage ?? state.phase}`;
        const created = await input.gh.run('gh', ['issue', 'create', '--title', title, '--body', body], options);
        if (created.exitCode !== 0) {
            return {
                status: 'pending',
                marker,
                substantive,
                reason: `the release incident could not be created: ${firstLine(created.stderr) || `exit ${String(created.exitCode)}`}; the escalation stays pending`,
            };
        }
        const match = /\/issues\/(\d+)/u.exec(created.stdout);
        const issue = match?.[1] === undefined ? undefined : Number(match[1]);
        const url = created.stdout
            .trim()
            .split(/\s+/u)
            .find((value) => /^https?:\/\//u.test(value));
        if (issue === undefined || !Number.isSafeInteger(issue) || issue <= 0) {
            return {
                status: 'pending',
                marker,
                substantive,
                reason: 'the created release incident carries no readable issue number; the next attempt checks the marker before creating again',
            };
        }
        const verified = await input.gh.run('gh', ['issue', 'view', String(issue), '--json', 'number,body,url'], options);
        if (verified.exitCode !== 0) {
            return {
                status: 'pending',
                marker,
                issue,
                ...(url === undefined ? {} : { url }),
                substantive,
                reason: `the created release incident #${String(issue)} could not be read back; the next attempt verifies the marker`,
            };
        }
        const viewed = parseJson(verified.stdout);
        if (!isRecord(viewed) ||
            viewed.number !== issue ||
            typeof viewed.body !== 'string' ||
            !viewed.body.includes(marker)) {
            return {
                status: 'pending',
                marker,
                issue,
                ...(url === undefined ? {} : { url }),
                substantive,
                reason: `the created release incident #${String(issue)} could not be verified by its marker`,
            };
        }
        const verifiedUrl = typeof viewed.url === 'string' ? viewed.url : url;
        return {
            status: 'created',
            marker,
            issue,
            ...(verifiedUrl === undefined ? {} : { url: verifiedUrl }),
            substantive,
        };
    });
}
export { RELEASE_PENDING_THRESHOLD_MS, releaseMonitorDecision } from './release-monitor.js';
