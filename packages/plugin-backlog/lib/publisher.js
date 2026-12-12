import { createHash } from 'node:crypto';
import { jobById, readBacklogConfig } from './config.js';
import { appTokenEnv } from './github.js';
import { emptyPublication, ensureStateDirectory, readIdentity, readPublication, writePublication, } from './state.js';
export class PublicationRejectedError extends Error {
    rule;
    constructor(rule) {
        super(`backlog publish: the draft was rejected by the "${rule}" rule; nothing was sent`);
        this.name = 'PublicationRejectedError';
        this.rule = rule;
    }
}
// The marker is split so this source file itself never carries one.
const PRIVATE_KEY_MARKER = new RegExp(['-----BEGIN ', '(?:RSA |EC |DSA |OPENSSH )?', 'PRIVATE KEY-----'].join(''), 'u');
const SECRET_PATTERNS = [
    PRIVATE_KEY_MARKER,
    /\bgh[pousr]_[A-Za-z0-9]{20,}\b/u,
    /\bgithub_pat_[A-Za-z0-9_]{20,}\b/u,
    /\bsk-[A-Za-z0-9]{20,}\b/u,
    /\bAKIA[0-9A-Z]{16}\b/u,
    /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/u,
];
const MACHINE_PATH_PATTERNS = [
    /(?:^|[^A-Za-z0-9+.-])[A-Za-z]:\\(?:[^\\\s"'`]*\\)?/u,
    /\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9$._-]+/u,
    /\/Users\/[A-Za-z0-9._-]+\//u,
    /\/home\/[A-Za-z0-9._-]+\//u,
];
const SESSION_ID_PATTERNS = [
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/iu,
    /\b(?:session|ses)[-_: ]+(?:id[-:= ]*)?[A-Za-z0-9][A-Za-z0-9_-]{7,}\b/iu,
];
const SESSION_QUOTE_PATTERNS = [
    /^\s*>\s*(?:user|assistant|system|tool)\s*:/imu,
    /^\s*(?:USER|ASSISTANT|SYSTEM|TOOL)\s*:/mu,
];
/** Reject a draft that would publish a secret, a machine path, or session material. */
export function sanitizePublicContent(text) {
    if (SECRET_PATTERNS.some((pattern) => pattern.test(text)))
        return { ok: false, rule: 'secret' };
    if (MACHINE_PATH_PATTERNS.some((pattern) => pattern.test(text))) {
        return { ok: false, rule: 'machine path' };
    }
    if (SESSION_ID_PATTERNS.some((pattern) => pattern.test(text))) {
        return { ok: false, rule: 'session identifier' };
    }
    if (SESSION_QUOTE_PATTERNS.some((pattern) => pattern.test(text))) {
        return { ok: false, rule: 'session quote' };
    }
    return { ok: true };
}
/** The stable fingerprint of one finding: the job plus its normalized title. */
export function fingerprintOf(job, title) {
    const normalized = title.trim().replace(/\s+/gu, ' ').toLowerCase();
    return createHash('sha256').update(`${job}\n${normalized}`).digest('hex').slice(0, 16);
}
const MARKER = /<!-- dsh-studio:backlog job=([^ ]+) fingerprint=([0-9a-f]+) -->/u;
function issueMarker(job, fingerprint) {
    return `<!-- dsh-studio:backlog job=${job} fingerprint=${fingerprint} -->`;
}
function commentMarker(job, fingerprint, occurrence) {
    const safe = occurrence.replace(/[^A-Za-z0-9._-]+/gu, '-');
    return `<!-- dsh-studio:backlog-comment job=${job} fingerprint=${fingerprint} occurrence=${safe} -->`;
}
function parseJson(text, what) {
    try {
        return JSON.parse(text);
    }
    catch {
        throw new Error(`backlog publish: ${what} returned unreadable JSON`);
    }
}
function labelNames(labels) {
    return (labels ?? [])
        .map((label) => (typeof label.name === 'string' ? label.name : ''))
        .filter((name) => name !== '');
}
function matchingIssues(issues, job, fingerprint) {
    return issues.filter((issue) => {
        const match = typeof issue.body === 'string' ? MARKER.exec(issue.body) : null;
        return match !== null && match[1] === job && match[2] === fingerprint;
    });
}
function issueNumberOf(createOutput) {
    const match = /\/issues\/(\d+)\s*$/u.exec(createOutput.trim());
    if (match === null) {
        throw new Error('backlog publish: the created issue number could not be read back');
    }
    return Number(match[1]);
}
function numberOf(issue) {
    if (typeof issue.number === 'number' && Number.isSafeInteger(issue.number) && issue.number > 0) {
        return issue.number;
    }
    throw new Error('backlog publish: the canonical issue has no readable number');
}
function labelsForJob(config, jobId, draftLabels) {
    const defaults = [];
    if (jobId === 'exploratory')
        defaults.push(config.labels.exploratory);
    if (jobId === 'refactoring')
        defaults.push(config.labels.refactoring);
    const labels = [...defaults, ...draftLabels]
        .map((label) => label.trim())
        .filter((label) => label !== '' && label !== config.labels.approval);
    const unique = [...new Set(labels)];
    // The automation never sets the owner's approval label and every issue
    // carries at least the configured automation label.
    return unique.length === 0 ? [config.labels.automation] : unique;
}
function ghResult(gh, args, token, root, signal) {
    return gh.run('gh', args, {
        cwd: root,
        env: appTokenEnv(token),
        ...(signal === undefined ? {} : { signal }),
    });
}
function ensureSuccess(result, action) {
    if (result.exitCode === 0)
        return;
    throw new Error(`backlog publish: ${action} failed (gh exit ${String(result.exitCode)}): ${result.stderr.trim().slice(0, 300)}`);
}
async function readBackIssue(input, number, options) {
    const fields = options.commentMarker === undefined
        ? 'number,title,body,state,labels,author'
        : 'number,state,comments';
    const view = await ghResult(input.gh, ['issue', 'view', String(number), '--json', fields], input.token, input.root, input.signal);
    ensureSuccess(view, `reading back issue #${String(number)}`);
    const parsed = parseJson(view.stdout, 'gh issue view');
    if (typeof parsed !== 'object' || parsed === null) {
        throw new Error('backlog publish: the issue read-back was not an object');
    }
    const issue = parsed;
    if (issue.number !== number) {
        throw new Error(`backlog publish: the read-back of issue #${String(number)} reported another number`);
    }
    if (options.expectState !== undefined && issue.state !== options.expectState) {
        throw new Error(`backlog publish: issue #${String(number)} was read back in state "${String(issue.state)}", expected "${options.expectState}"`);
    }
    if (options.commentMarker !== undefined) {
        const markerText = options.commentMarker;
        const seen = (issue.comments ?? []).some((comment) => typeof comment.body === 'string' && comment.body.includes(markerText));
        if (!seen) {
            throw new Error(`backlog publish: the comment at issue #${String(number)} could not be read back`);
        }
    }
    return issue;
}
function assertCreateReadBack(issue, input, number, title, marker, labels) {
    if (issue.title !== title) {
        throw new Error(`backlog publish: the created issue #${String(number)} read back a different title`);
    }
    if (typeof issue.body !== 'string' || !issue.body.includes(marker)) {
        throw new Error(`backlog publish: the created issue #${String(number)} read back without its marker`);
    }
    const seen = labelNames(issue.labels);
    for (const label of labels) {
        if (!seen.includes(label)) {
            throw new Error(`backlog publish: the created issue #${String(number)} read back without the label "${label}"`);
        }
    }
    const author = issue.author?.login;
    if (input.identity !== undefined && author !== input.identity.appLogin) {
        throw new Error(`backlog publish: the created issue #${String(number)} was not authored by ${input.identity.appLogin}`);
    }
}
function recordOf(record) {
    return record ?? emptyPublication();
}
/**
 * Publish one draft: sanitize, deduplicate, create or comment, read back, and
 * only then commit the local publication record.
 */
export async function publishDraft(input) {
    const job = jobById(input.config, input.jobId);
    if (job === undefined) {
        throw new Error(`backlog publish: "${input.jobId}" is not a registry job; use one of ${input.config.jobs.map((entry) => entry.id).join(', ')}`);
    }
    const title = input.title.trim();
    if (title === '')
        throw new Error('backlog publish: an issue title is required');
    if (input.body.trim() === '')
        throw new Error('backlog publish: an issue body is required');
    const sanitized = sanitizePublicContent(`${title}\n${input.body}`);
    if (!sanitized.ok)
        throw new PublicationRejectedError(sanitized.rule);
    const fingerprint = fingerprintOf(job.id, title);
    const marker = issueMarker(job.id, fingerprint);
    const occurrence = input.occurrence?.trim() || 'manual';
    const labels = labelsForJob(input.config, job.id, input.labels ?? []);
    const cap = input.cap ?? job.cap;
    const runId = input.runId?.trim() || occurrence;
    const now = input.now ?? new Date().toISOString();
    await ensureStateDirectory(input.root);
    const record = recordOf(await readPublication(input.root, job.id));
    const primaryLabel = labels[0] ?? input.config.labels.automation;
    const listed = await ghResult(input.gh, [
        'issue',
        'list',
        '--label',
        primaryLabel,
        '--state',
        'all',
        '--limit',
        '200',
        '--json',
        'number,title,body,state,labels,author',
    ], input.token, input.root, input.signal);
    ensureSuccess(listed, 'listing the canonical issues');
    const parsed = parseJson(listed.stdout, 'gh issue list');
    const issues = Array.isArray(parsed) ? parsed : [];
    const matches = matchingIssues(issues, job.id, fingerprint);
    const open = matches.find((issue) => issue.state === 'OPEN');
    const canonical = open ?? matches[0];
    if (canonical === undefined) {
        const used = record.runs[runId] ?? 0;
        if (used >= cap)
            return { action: 'capped', fingerprint };
        const created = await ghResult(input.gh, [
            'issue',
            'create',
            '--title',
            title,
            '--body',
            `${input.body}\n\n${marker}`,
            ...labels.flatMap((label) => ['--label', label]),
        ], input.token, input.root, input.signal);
        ensureSuccess(created, 'creating the issue');
        const number = issueNumberOf(created.stdout);
        const readBack = await readBackIssue(input, number, { expectState: 'OPEN' });
        assertCreateReadBack(readBack, input, number, title, marker, labels);
        const next = {
            findings: {
                ...record.findings,
                [fingerprint]: { issue: number, lastOccurrence: occurrence, updatedAt: now },
            },
            runs: { ...record.runs, [runId]: used + 1 },
        };
        await writePublication(input.root, job.id, next);
        return { action: 'created', issue: number, fingerprint };
    }
    const number = numberOf(canonical);
    const finding = record.findings[fingerprint];
    if (finding?.lastOccurrence === occurrence) {
        return { action: 'unchanged', issue: number, fingerprint };
    }
    let reopened = false;
    if (canonical.state !== 'OPEN') {
        const reopenedResult = await ghResult(input.gh, ['issue', 'reopen', String(number)], input.token, input.root, input.signal);
        ensureSuccess(reopenedResult, `reopening issue #${String(number)}`);
        reopened = true;
    }
    const markerText = commentMarker(job.id, fingerprint, occurrence);
    const commented = await ghResult(input.gh, ['issue', 'comment', String(number), '--body', `${input.body}\n\n${markerText}`], input.token, input.root, input.signal);
    ensureSuccess(commented, `commenting on issue #${String(number)}`);
    await readBackIssue(input, number, {
        expectState: 'OPEN',
        commentMarker: markerText,
    });
    const next = {
        findings: {
            ...record.findings,
            [fingerprint]: { issue: number, lastOccurrence: occurrence, updatedAt: now },
        },
        runs: record.runs,
    };
    await writePublication(input.root, job.id, next);
    return { action: reopened ? 'reopened' : 'commented', issue: number, fingerprint };
}
const OUTPUT = {
    schema: {
        type: 'object',
        properties: {
            action: { type: 'string' },
            issue: { type: 'number' },
            fingerprint: { type: 'string' },
        },
        required: ['action', 'fingerprint'],
        additionalProperties: false,
    },
    render: (_args, value) => {
        const output = typeof value === 'object' && value !== null
            ? value
            : {};
        const issue = typeof output.issue === 'number' ? ` #${String(output.issue)}` : '';
        return [
            {
                type: 'text',
                text: `backlog publish: ${String(output.action ?? 'unknown')}${issue}`,
            },
        ];
    },
};
/** The publication tool; the only Host path that creates issues or comments. */
export function buildPublishTool(deps) {
    const readConfig = deps.readConfig ?? readBacklogConfig;
    return {
        name: 'backlog_publish',
        description: 'Sanitize and publish one backlog finding as an app-authored issue, or add one comment to its canonical issue. Refuses secrets, machine paths, session identifiers, and session quotes; deduplicates by a hidden stable fingerprint; reopens a closed recurrence; keeps the per-job cap; reads every write back. It never edits an issue body, deletes an issue, or sets the approval label.',
        parameters: {
            job: {
                type: 'string',
                required: true,
                description: 'Registry job id the finding belongs to.',
            },
            title: { type: 'string', required: true, description: 'Public issue title.' },
            body: {
                type: 'string',
                required: true,
                description: 'Public issue body without private material.',
            },
            labels: {
                type: 'array',
                items: { type: 'string' },
                description: 'Additional configured labels; the job label is added automatically.',
            },
            occurrence: {
                type: 'string',
                description: 'Occurrence identity of this publication (for example a window or run key). A replay of the same occurrence sends no second comment.',
            },
            runId: {
                type: 'string',
                description: 'Run identity for the per-job cap; defaults to the occurrence.',
            },
            cap: { type: 'integer', description: 'Override the registry cap; defaults to the job cap.' },
        },
        output: OUTPUT,
        async execute(args, exec) {
            if (typeof args !== 'object' || args === null) {
                throw new Error('backlog publish: arguments must be an object');
            }
            const record = args;
            const root = deps.resolveRoot(exec);
            const config = readConfig(root);
            const token = await deps.token(root, exec.signal);
            const identity = await readIdentity(root);
            const labels = Array.isArray(record.labels)
                ? record.labels.filter((label) => typeof label === 'string')
                : undefined;
            return publishDraft({
                root,
                config,
                jobId: typeof record.job === 'string' ? record.job : '',
                title: typeof record.title === 'string' ? record.title : '',
                body: typeof record.body === 'string' ? record.body : '',
                ...(labels === undefined ? {} : { labels }),
                ...(typeof record.occurrence === 'string' ? { occurrence: record.occurrence } : {}),
                ...(typeof record.runId === 'string' ? { runId: record.runId } : {}),
                ...(typeof record.cap === 'number' ? { cap: record.cap } : {}),
                token,
                gh: deps.gh,
                ...(identity === undefined ? {} : { identity }),
                ...(exec.signal === undefined ? {} : { signal: exec.signal }),
            });
        },
    };
}
