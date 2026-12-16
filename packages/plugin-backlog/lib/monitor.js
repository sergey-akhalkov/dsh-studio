import { readBacklogConfig } from './config.js';
import { dependencyMergeGate } from './dependency.js';
import { appTokenEnv, isAppLogin } from './github.js';
import { appPushUrl, commitArchive, implementationBranch, ownerApprovalOnHead, prepareArchive, pushEnvironment, resolveChangeWorkspace, unarchiveChange, } from './implementation.js';
import { deliverIssueWork, ensureIssueTask, recordIssueStage, } from './issue-delivery.js';
import { transitionIssueLabels } from './publisher.js';
import { releaseMonitorDecision } from './release-monitor.js';
import { readReleaseState } from './release-state.js';
import { observeRelease } from './release-status.js';
import { appendJournalEntry, listIssueBindings, listMonitorRecords, readApproval, readCheckoutLock, readIdentity, readIssueBinding, readMonitorRecord, readPresentation, updateIssueBinding, writeApproval, writeMonitorRecord, writePresentation, } from './state.js';
/** The automation branch a pull request belongs to. */
export function pullRequestKind(headRefName) {
    if (headRefName.startsWith('automation/change/')) {
        const change = headRefName.slice('automation/change/'.length);
        return change === '' ? undefined : { kind: 'proposal', change };
    }
    if (headRefName.startsWith('automation/impl/')) {
        const change = headRefName.slice('automation/impl/'.length);
        return change === '' ? undefined : { kind: 'implementation', change };
    }
    if (headRefName.startsWith('automation/dependencies/')) {
        const branch = headRefName.slice('automation/dependencies/'.length);
        return branch === '' ? undefined : { kind: 'dependency', change: branch };
    }
    return undefined;
}
const COMMIT = /^[0-9a-f]{40}$/u;
/** shortcut: one inactivity window; add a registry key when a repository needs another. */
const STALE_MS = 24 * 60 * 60 * 1000;
function parseTime(value) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
}
/** The covered issue numbers from exact standalone `Refs #<n>` lines. */
function coveredIssuesOf(body) {
    if (body === undefined)
        return [];
    const issues = [];
    for (const line of body.split(/\r?\n/u)) {
        const match = /^Refs #(\d+)$/u.exec(line.trim());
        if (match?.[1] !== undefined)
            issues.push(Number(match[1]));
    }
    return [...new Set(issues)];
}
/** The latest APPROVED owner review on the presented head after the presentation. */
export const acceptedMonitorApproval = ownerApprovalOnHead;
/** The ignored-review lines for one entry: app, foreign, stale-head, pre-presentation. */
export function ignoredReviewLines(input) {
    const ignored = [];
    for (const review of input.reviews) {
        if (isAppLogin(review.login, input.appLogin)) {
            ignored.push(`review ${String(review.id)} is the automation app's own and is ignored`);
            continue;
        }
        if (review.login !== input.ownerLogin) {
            ignored.push(`review ${String(review.id)} is from a foreign account and is ignored`);
            continue;
        }
        if (input.presentation !== undefined) {
            if (review.commitId !== input.presentation.headSha) {
                ignored.push(`review ${String(review.id)} approves another head and is ignored`);
                continue;
            }
            if (parseTime(review.submittedAt) < parseTime(input.presentation.presentedAt)) {
                ignored.push(`review ${String(review.id)} was submitted before the presentation and is ignored`);
            }
        }
    }
    return ignored;
}
/** Whether every expected check is green; an absent set is still waiting for its CI, never green. */
export function monitorChecksGreen(checks) {
    if (checks.length === 0)
        return false;
    return checks.every((check) => check.status === 'completed' &&
        (check.conclusion === 'success' ||
            check.conclusion === 'neutral' ||
            check.conclusion === 'skipped'));
}
const FAILED_CONCLUSIONS = new Set([
    'failure',
    'timed_out',
    'cancelled',
    'startup_failure',
    'action_required',
]);
/**
 * The distinct failed check-attempt identities on one head. Repeated polls of
 * the same attempt and multiple failed jobs in that attempt produce one key;
 * a rerun or a new head produces another.
 */
export function failedAttemptKeys(checks, fallbackHead) {
    const keys = new Set();
    for (const check of checks) {
        if (check.status !== 'completed' ||
            check.conclusion === null ||
            !FAILED_CONCLUSIONS.has(check.conclusion)) {
            continue;
        }
        const head = check.headSha ?? fallbackHead;
        const run = check.runId ?? check.id ?? check.name;
        const attempt = check.runAttempt ?? 1;
        keys.add(`${head}:${String(run)}:${String(attempt)}`);
    }
    return [...keys].sort();
}
function remarkDigest(text) {
    let hash = 0;
    for (let index = 0; index < (text ?? '').length; index += 1) {
        hash = (hash * 31 + (text ?? '').charCodeAt(index)) >>> 0;
    }
    return hash.toString(16);
}
function remarkRevisionOf(remark) {
    return `${remark.id}:${remark.sourceState ?? remark.kind}:${String(remark.at)}:${remarkDigest(remark.body)}`;
}
/**
 * The newest owner remark — a changes-requested review, a substantive commented
 * review, an owner comment, or an owner code review comment — after the
 * processing boundary. A remark the monitor already handed to the update path,
 * an approval, or the archive commit superseded never decides the next action
 * again.
 */
export function outstandingRemarks(entry, identity) {
    const remarks = [];
    const boundary = parseTime(entry.monitor?.remarksProcessedAt ?? '');
    const processed = entry.monitor?.processedRemarks ?? {};
    const consider = (id, login, at, reason, kind, sourceState, body) => {
        if (Number.isNaN(at) || at <= 0)
            return;
        const revision = remarkRevisionOf({
            kind,
            id,
            sourceState,
            at,
            ...(body === undefined ? {} : { body }),
        });
        if (processed[id] === revision)
            return;
        if (processed[id] === undefined && at <= boundary)
            return;
        remarks.push({
            id,
            login,
            at,
            reason,
            kind,
            revision,
            ...(body === undefined || body.trim() === '' ? {} : { body }),
        });
    };
    for (const review of entry.reviews) {
        if (review.login !== identity.ownerLogin || isAppLogin(review.login, identity.appLogin))
            continue;
        if (review.state === 'CHANGES_REQUESTED') {
            // A changes-requested review on an earlier head still reworks the branch.
            consider(`review:${String(review.id)}`, review.login, parseTime(review.submittedAt), 'changes-requested review', 'review', review.state, review.body);
            continue;
        }
        // A substantive COMMENTED review asks for a fix without requesting changes;
        // a bare COMMENTED carries its substance in the inline review comments.
        if (review.state === 'COMMENTED' && (review.body ?? '').trim() !== '') {
            consider(`review:${String(review.id)}`, review.login, parseTime(review.submittedAt), 'commented review', 'review', review.state, review.body);
        }
    }
    for (const comment of entry.comments) {
        if (comment.login !== identity.ownerLogin)
            continue;
        if (isAppLogin(comment.login, identity.appLogin))
            continue;
        const at = parseTime(comment.updatedAt ?? comment.createdAt);
        const id = comment.kind === 'review'
            ? `review-comment:${String(comment.threadId ?? comment.id)}`
            : `comment:${String(comment.id)}`;
        consider(id, comment.login, at, 'owner comment', 'comment', comment.updatedAt ?? comment.createdAt, comment.body);
    }
    return remarks.sort((left, right) => left.at - right.at || left.id.localeCompare(right.id));
}
function latestRemark(entry, identity) {
    const all = outstandingRemarks(entry, identity);
    return all[all.length - 1];
}
/** The hidden marker an app reply carries to confirm one remark revision. */
export function replyMarker(remark) {
    return `<!-- dsh-studio:backlog-reply remark=${encodeURIComponent(remark.id)} revision=${encodeURIComponent(remark.revision)} -->`;
}
/** Confirm that an app-authored reply exists for one owner remark. */
export function remarkReplyConfirmed(entry, remark, appLogin) {
    const marker = replyMarker(remark);
    return entry.comments.some((comment) => comment.login !== '' &&
        isAppLogin(comment.login, appLogin) &&
        (comment.body ?? '').includes(marker));
}
/**
 * The original live H1 approval that permits converting a legacy H2 approval
 * wait. H1 must have been approved by the owner before the archive commit, and
 * no later changes-requested review or dismissal may supersede it.
 */
export function legacyH1Approval(entry, identity) {
    const archive = entry.monitor?.archive;
    const approval = entry.approval;
    const presentation = entry.presentation;
    if (archive === undefined ||
        approval === undefined ||
        presentation === undefined ||
        entry.pullRequest.headRefOid !== archive.h2 ||
        approval.commitSha !== archive.h2 ||
        presentation.headSha !== archive.h2) {
        return undefined;
    }
    const archivedAt = parseTime(archive.archivedAt);
    let accepted;
    for (const review of entry.reviews) {
        if (review.login !== identity.ownerLogin || review.state !== 'APPROVED')
            continue;
        if (review.commitId !== archive.h1)
            continue;
        const submitted = parseTime(review.submittedAt);
        if (submitted <= 0 || (archivedAt > 0 && submitted > archivedAt))
            continue;
        if (accepted === undefined || submitted > parseTime(accepted.submittedAt))
            accepted = review;
    }
    if (accepted === undefined)
        return undefined;
    const superseded = entry.reviews.some((review) => review.login === identity.ownerLogin &&
        review.state === 'CHANGES_REQUESTED' &&
        parseTime(review.submittedAt) >= parseTime(accepted.submittedAt));
    return superseded ? undefined : accepted;
}
/** Why the monitor must not automate this pull request, or undefined when it may. */
function foreignPullRequest(entry, input) {
    const app = input.identity.appLogin.trim();
    if (app === '' || !isAppLogin(entry.pullRequest.author, app)) {
        return `pull request #${String(entry.pullRequest.number)} is not authored by the automation app; it is never automated`;
    }
    const repositoryOwner = input.repository.split('/')[0]?.toLowerCase() ?? '';
    if (repositoryOwner === '' ||
        entry.pullRequest.headRepositoryOwner.toLowerCase() !== repositoryOwner) {
        return `pull request #${String(entry.pullRequest.number)} comes from another repository than ${input.repository}; it is never automated`;
    }
    return undefined;
}
function decideEntry(entry, input) {
    const kind = pullRequestKind(entry.pullRequest.headRefName);
    const head = entry.pullRequest.headRefOid;
    const ignored = ignoredReviewLines({
        reviews: entry.reviews,
        presentation: entry.presentation,
        ownerLogin: input.identity.ownerLogin,
        appLogin: input.identity.appLogin,
    });
    if (kind === undefined) {
        return {
            number: entry.pullRequest.number,
            kind: 'unknown',
            head,
            action: 'ignore',
            reasons: ['an unknown automation branch prefix never merges'],
            ignored,
        };
    }
    const foreign = foreignPullRequest(entry, input);
    if (foreign !== undefined) {
        return {
            number: entry.pullRequest.number,
            kind: 'unknown',
            head,
            action: 'ignore',
            reasons: [foreign],
            ignored,
        };
    }
    const remarks = outstandingRemarks(entry, input.identity);
    const archive = kind.kind === 'implementation' ? entry.monitor?.archive : undefined;
    const base = {
        number: entry.pullRequest.number,
        kind: kind.kind,
        change: kind.change,
        head,
        ...(remarks.length === 0 ? {} : { remarks }),
    };
    const green = monitorChecksGreen(entry.checks);
    const presentation = entry.presentation;
    const approval = acceptedMonitorApproval({
        reviews: entry.reviews,
        presentation,
        ownerLogin: input.identity.ownerLogin,
        appLogin: input.identity.appLogin,
    });
    const remark = latestRemark(entry, input.identity);
    const archiveRemark = [...remarks]
        .filter((candidate) => archive !== undefined && candidate.at > parseTime(archive.archivedAt))
        .sort((left, right) => right.at - left.at)[0];
    const approvalAt = approval === undefined ? 0 : parseTime(approval.submittedAt);
    const remarkWins = remark !== undefined && remark.at > approvalAt;
    if (presentation === undefined ||
        (presentation.headSha !== head && !(archive !== undefined && archive.h2 === head))) {
        // A new head invalidates the previous approval; the monitor presents it.
        return {
            ...base,
            action: 'present',
            reasons: [
                presentation === undefined
                    ? 'no head has been presented to the owner yet'
                    : 'the head moved after the previous presentation; a new review is required',
            ],
            ignored,
        };
    }
    // An owner remark after the archive commit cancels the pending merge and
    // restores the change, even when the same head was approved afterwards: the
    // restore, the re-run reviews, and a new approval cycle come first.
    if (archive !== undefined && archiveRemark !== undefined) {
        return {
            ...base,
            action: 'unarchive',
            reasons: [`${archiveRemark.reason} after the archive commit cancels the pending merge`],
            ignored,
        };
    }
    // A remark after the approval but before the archive commit updates the branch.
    if (remarkWins) {
        return {
            ...base,
            action: 'update',
            reasons: [`${remark.reason} asks for a branch update before the approval path`],
            ignored,
        };
    }
    if (entry.pullRequest.mergeable === 'CONFLICTING') {
        return {
            ...base,
            action: 'update',
            reasons: ['the branch conflicts with its base and is updated by a base merge'],
            ignored,
        };
    }
    // A red check never merges; a repeated failure escalates once.
    if (!green) {
        const failures = entry.monitor?.failures ?? 0;
        if (failures >= 2 && entry.monitor?.escalatedAt === undefined) {
            return {
                ...base,
                action: 'escalate',
                reasons: ['checks failed twice in a row; the owner is told once'],
                ignored,
            };
        }
        return {
            ...base,
            action: 'wait',
            reasons: ['a pull-request check is red or still running'],
            ignored,
        };
    }
    if (archive !== undefined &&
        head === archive.h2 &&
        archive.branchHead === undefined &&
        (entry.approval === undefined ||
            entry.approval.commitSha !== archive.h1 ||
            approval === undefined ||
            String(approval.id) !== String(entry.approval.reviewId))) {
        return {
            ...base,
            action: 'wait',
            reasons: [
                'the recorded H1 approval is dismissed, superseded, or no longer live; the archive merge is cancelled and no H2 approval is requested',
            ],
            ignored,
        };
    }
    if (approval === undefined) {
        const presentedAt = parseTime(presentation.presentedAt);
        const stale = input.staleMs ?? STALE_MS;
        const idle = input.now - presentedAt;
        if (idle >= stale && entry.monitor?.escalatedAt === undefined) {
            return {
                ...base,
                action: 'escalate',
                reasons: [
                    `the presented head has waited ${String(Math.round(idle / 3_600_000))}h without the owner's review`,
                ],
                ignored,
            };
        }
        return {
            ...base,
            action: 'wait',
            reasons: ['waiting for the owner APPROVED review on the presented head'],
            ignored,
        };
    }
    const processed = entry.monitor?.processedReviews?.includes(approval.id) === true;
    if (kind.kind === 'proposal') {
        // A proposal merges only while its receipt still verifies on the current
        // commit: a signature written for another plan authorizes nothing.
        if (entry.receipt !== 'match') {
            if (!processed) {
                return {
                    ...base,
                    action: 'approve',
                    reasons: [
                        entry.receipt === 'missing'
                            ? 'the owner approved the presented proposal head; the receipt signs the current plan'
                            : 'the receipt signs another plan; the owner approval re-signs the presented plan',
                    ],
                    ignored,
                };
            }
            return {
                ...base,
                action: 'wait',
                reasons: [
                    'the signed receipt does not verify for the current proposal head; the owner must approve the re-presented plan',
                ],
                ignored,
            };
        }
        if (!processed || entry.approval?.commitSha !== head) {
            return {
                ...base,
                action: 'approve',
                reasons: ['the owner approved the presented proposal head'],
                ignored,
            };
        }
        return {
            ...base,
            action: 'merge',
            reasons: ['the approved proposal head has green checks and a current receipt'],
            ignored,
        };
    }
    if (kind.kind === 'dependency') {
        // The dependency branch carries no plan, receipt, or archive: the owner's
        // APPROVED review on the presented head plus green checks and current
        // saved assessments merge it directly.
        const assessments = entry.dependencyAssessment;
        if (assessments === undefined || !assessments.ok) {
            return {
                ...base,
                action: 'wait',
                reasons: [
                    assessments?.reason ??
                        'no current dependency assessment evidence is bound to this pull request head; merge is blocked',
                ],
                ignored,
            };
        }
        return {
            ...base,
            action: 'merge',
            reasons: ['the owner approved the presented dependency head and its checks are green'],
            ignored,
        };
    }
    if (archive !== undefined) {
        if (entry.integrationStatus?.state === 'review-required') {
            return {
                ...base,
                action: 'unarchive',
                reasons: [
                    'a recorded post-archive conflict obligation requires restoring the active change for a fresh integration review',
                ],
                ignored,
            };
        }
        if (head !== archive.h2 && head !== archive.branchHead) {
            return {
                ...base,
                action: 'unarchive',
                reasons: [
                    'an implementation edit after the archive commit requires restoring the active change for review and a new approval',
                ],
                ignored,
            };
        }
        // `h2` stays the archive commit and never moves; a base merge records the
        // new head awaiting the owner's approval beside it, so a later unarchive
        // still reverses only the archive commit's own spec sync.
        const awaiting = archive.branchHead ?? archive.h2;
        if (awaiting !== head) {
            return {
                ...base,
                action: 'update',
                reasons: ['the head moved after the archive commit; the archive state is stale'],
                ignored,
            };
        }
        const branchChanged = archive.branchHead !== undefined && head === archive.branchHead;
        if (branchChanged) {
            if (!processed || entry.approval?.commitSha !== head) {
                return {
                    ...base,
                    action: 'approve',
                    reasons: ['the base-merge head awaits the owner approval; record its approval'],
                    ignored,
                };
            }
            return {
                ...base,
                action: 'merge',
                reasons: [
                    'the owner approved the revised head after the base merge and its checks are green',
                ],
                ignored,
            };
        }
        // A base merge or any other implementation change after H1 invalidates the
        // original approval: only the exact verified archive-only H2 inherits it.
        if (head !== archive.h2) {
            return {
                ...base,
                action: 'update',
                reasons: [
                    'the head is not the verified archive-only successor of H1; the archive state is stale',
                ],
                ignored,
            };
        }
        if (entry.receipt !== 'match') {
            return {
                ...base,
                action: 'wait',
                reasons: ['H1 adoption evidence no longer verifies; the archive merge is blocked'],
                ignored,
            };
        }
        const recorded = entry.approval;
        if (recorded === undefined ||
            recorded.commitSha !== archive.h1 ||
            approval === undefined ||
            String(approval.id) !== String(recorded.reviewId)) {
            return {
                ...base,
                action: 'wait',
                reasons: [
                    'the recorded H1 approval is dismissed, superseded, or no longer live; the archive merge is cancelled and no H2 approval is requested',
                ],
                ignored,
            };
        }
        return {
            ...base,
            action: 'merge',
            reasons: [
                'the standing H1 approval authorizes the verified archive-only H2 and its checks are green; no H2 approval is needed',
            ],
            ignored,
        };
    }
    if (entry.receipt !== 'match') {
        if (!processed) {
            return {
                ...base,
                action: 'approve',
                reasons: [
                    entry.receipt === 'missing'
                        ? 'the owner approved the implementation head; the receipt signs the current plan'
                        : 'the receipt signs another plan; the owner approval re-signs the presented plan',
                ],
                ignored,
            };
        }
        return {
            ...base,
            action: 'wait',
            reasons: [
                'the receipt does not match the current whole-spec PASS; the owner must approve the re-presented plan',
            ],
            ignored,
        };
    }
    if (!processed || entry.approval?.commitSha !== head) {
        return {
            ...base,
            action: 'approve',
            reasons: ['the owner approved the implementation head; record H1 as the archive permission'],
            ignored,
        };
    }
    if (!entry.integration || entry.integrationStatus?.state === 'review-required') {
        const status = entry.integrationStatus;
        if (status === undefined) {
            return {
                ...base,
                action: 'wait',
                reasons: [
                    'the shared integration readiness service is unavailable; no integration review was started',
                ],
                ignored,
            };
        }
        if (!status.readiness.ready) {
            return {
                ...base,
                action: 'wait',
                reasons: [
                    `integration review is not yet eligible: ${status.readiness.detail}; ${status.readiness.remedy}`,
                ],
                ignored,
            };
        }
        // Recording H1 is not enough: the final branch must have its own current
        // integration-review PASS, and readiness is checked before any start.
        return {
            ...base,
            action: 'review',
            reasons: [
                'H1 is recorded; the change is ready for the integration-review start on the final implementation branch',
            ],
            ignored,
        };
    }
    return {
        ...base,
        action: 'archive',
        reasons: [
            'H1 is approved, the receipt matches the current PASS, and the integration review passed',
        ],
        ignored,
    };
}
/** Plan the monitor decisions; pure over the read snapshot, so it can be tested. */
export function planMonitor(input) {
    return input.entries
        .map((entry) => decideEntry(entry, input))
        .sort((left, right) => left.number - right.number);
}
const OUTPUT = {
    schema: { type: 'object', additionalProperties: true },
    render: (_args, value) => [
        { type: 'text', text: JSON.stringify(value, null, 2) },
    ],
};
function fail(message) {
    throw new Error(`backlog monitor: ${message}`);
}
function firstLine(text) {
    return text.trim().split('\n')[0]?.trim() ?? '';
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function parseJson(text, what) {
    try {
        return JSON.parse(text);
    }
    catch {
        return fail(`${what} returned unreadable JSON`);
    }
}
async function repositoryOf(deps, root, token, config, signal) {
    if (config.repository !== undefined)
        return config.repository;
    const view = await deps.gh.run('gh', ['repo', 'view', '--json', 'nameWithOwner'], {
        cwd: root,
        env: appTokenEnv(token),
        ...(signal === undefined ? {} : { signal }),
    });
    const name = view.exitCode === 0 ? parseJson(view.stdout, 'gh repo view') : undefined;
    if (isRecord(name) && typeof name.nameWithOwner === 'string')
        return name.nameWithOwner;
    return fail('the target repository could not be read; run backlog_admin preflight');
}
/** The GitHub list page size the monitor asks for; the API caps it at 100. */
const PAGE_SIZE = 100;
/** shortcut: 100 pages per list, raise MAX_PAGES when a list legitimately exceeds 10k entries. */
const MAX_PAGES = 100;
/**
 * Read every page of one GitHub list. An array endpoint ends on its first short
 * page; the check-run endpoint also declares `total_count`, so a set smaller
 * than the declared total refuses. Nothing is decided from a truncated read: a
 * check set or a review list missing its last page never looks green, approved,
 * or free of a remark.
 */
async function readAllPages(input) {
    const items = [];
    let total;
    const separator = input.path.includes('?') ? '&' : '?';
    for (let page = 1;; page += 1) {
        if (page > MAX_PAGES) {
            fail(`${input.what} names more than ${String(MAX_PAGES * PAGE_SIZE)} entries; nothing is decided from a read this large`);
        }
        const response = await input.api.request({
            method: 'GET',
            path: `${input.path}${separator}per_page=${String(PAGE_SIZE)}&page=${String(page)}`,
            token: input.token,
            ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        if (response.status !== 200) {
            fail(`${input.what} could not be read (HTTP ${String(response.status)})`);
        }
        const data = response.data;
        const pageItems = Array.isArray(data)
            ? data
            : isRecord(data) && Array.isArray(data.check_runs)
                ? data.check_runs
                : undefined;
        if (pageItems === undefined)
            fail(`${input.what} returned an unreadable page`);
        if (isRecord(data) && typeof data.total_count === 'number')
            total = data.total_count;
        for (const entry of pageItems)
            if (isRecord(entry))
                items.push(entry);
        if (pageItems.length < PAGE_SIZE)
            break;
    }
    if (total !== undefined && items.length < total) {
        fail(`${input.what} is incomplete: ${String(items.length)} of ${String(total)} were read, so nothing is decided from the truncated read`);
    }
    return items;
}
/** Read the app token's reviews for one pull request. */
async function readReviews(api, repository, token, pullRequest, signal) {
    const items = await readAllPages({
        api,
        token,
        path: `/repos/${repository}/pulls/${String(pullRequest)}/reviews`,
        what: `the reviews of #${String(pullRequest)}`,
        ...(signal === undefined ? {} : { signal }),
    });
    const reviews = [];
    for (const entry of items) {
        const user = isRecord(entry.user) ? entry.user : {};
        if ((typeof entry.id !== 'number' && typeof entry.id !== 'string') ||
            typeof user.login !== 'string' ||
            typeof entry.state !== 'string' ||
            typeof entry.commit_id !== 'string' ||
            typeof entry.submitted_at !== 'string') {
            continue;
        }
        reviews.push({
            id: entry.id,
            login: user.login,
            state: entry.state,
            commitId: entry.commit_id,
            submittedAt: entry.submitted_at,
            ...(typeof entry.body === 'string' ? { body: entry.body } : {}),
        });
    }
    return reviews;
}
/** Read every owner-facing comment: the issue comments and the code review comments. */
async function readComments(api, repository, token, pullRequest, signal) {
    const number = String(pullRequest);
    const lists = [
        {
            path: `/repos/${repository}/issues/${number}/comments`,
            what: `the comments of #${number}`,
            kind: 'issue',
        },
        {
            path: `/repos/${repository}/pulls/${number}/comments`,
            what: `the review comments of #${number}`,
            kind: 'review',
        },
    ];
    const comments = [];
    for (const list of lists) {
        const items = await readAllPages({
            api,
            token,
            ...list,
            ...(signal === undefined ? {} : { signal }),
        });
        for (const entry of items) {
            const user = isRecord(entry.user) ? entry.user : {};
            if (typeof entry.id !== 'number' ||
                typeof user.login !== 'string' ||
                typeof entry.created_at !== 'string') {
                continue;
            }
            comments.push({
                id: entry.id,
                login: user.login,
                createdAt: entry.created_at,
                ...(typeof entry.updated_at === 'string' ? { updatedAt: entry.updated_at } : {}),
                kind: list.kind,
                ...(typeof entry.in_reply_to_id === 'number' ? { inReplyTo: entry.in_reply_to_id } : {}),
                ...(list.kind === 'review'
                    ? { threadId: typeof entry.in_reply_to_id === 'number' ? entry.in_reply_to_id : entry.id }
                    : {}),
                ...(typeof entry.body === 'string' ? { body: entry.body } : {}),
            });
        }
    }
    return comments;
}
/** Read every check on one head. */
async function readChecks(api, repository, token, head, signal) {
    const items = await readAllPages({
        api,
        token,
        path: `/repos/${repository}/commits/${head}/check-runs`,
        what: `the checks on ${head.slice(0, 12)}`,
        ...(signal === undefined ? {} : { signal }),
    });
    const checks = [];
    for (const entry of items) {
        if (typeof entry.name !== 'string' || typeof entry.status !== 'string')
            continue;
        checks.push({
            name: entry.name,
            status: entry.status,
            conclusion: typeof entry.conclusion === 'string' ? entry.conclusion : null,
            ...(typeof entry.id === 'number' || typeof entry.id === 'string' ? { id: entry.id } : {}),
            ...(isRecord(entry.check_suite) &&
                (typeof entry.check_suite.id === 'number' || typeof entry.check_suite.id === 'string')
                ? { runId: entry.check_suite.id }
                : {}),
            ...(typeof entry.run_attempt === 'number'
                ? { runAttempt: entry.run_attempt }
                : isRecord(entry.check_suite) && typeof entry.check_suite.run_attempt === 'number'
                    ? { runAttempt: entry.check_suite.run_attempt }
                    : {}),
            ...(typeof entry.head_sha === 'string' ? { headSha: entry.head_sha } : {}),
        });
    }
    return checks;
}
async function listOpenPullRequests(deps, root, token, signal) {
    const listed = await deps.gh.run('gh', [
        'pr',
        'list',
        '--state',
        'open',
        '--limit',
        '100',
        '--json',
        'number,headRefName,headRefOid,baseRefName,author,headRepositoryOwner,mergeable,body',
    ], { cwd: root, env: appTokenEnv(token), ...(signal === undefined ? {} : { signal }) });
    if (listed.exitCode !== 0) {
        fail(`the open pull-request list could not be read: ${firstLine(listed.stderr)}`);
    }
    const parsed = parseJson(listed.stdout, 'gh pr list');
    if (!Array.isArray(parsed))
        fail('gh pr list returned a non-array');
    const pullRequests = [];
    for (const entry of parsed) {
        if (!isRecord(entry))
            continue;
        const author = isRecord(entry.author) ? entry.author.login : undefined;
        const headRepositoryOwner = isRecord(entry.headRepositoryOwner)
            ? entry.headRepositoryOwner.login
            : undefined;
        if (typeof entry.number !== 'number' ||
            typeof entry.headRefName !== 'string' ||
            typeof entry.headRefOid !== 'string' ||
            typeof entry.baseRefName !== 'string' ||
            typeof author !== 'string' ||
            typeof headRepositoryOwner !== 'string') {
            continue;
        }
        pullRequests.push({
            number: entry.number,
            headRefName: entry.headRefName,
            headRefOid: entry.headRefOid,
            baseRefName: entry.baseRefName,
            author,
            headRepositoryOwner,
            mergeable: typeof entry.mergeable === 'string' ? entry.mergeable : null,
            ...(typeof entry.body === 'string' ? { body: entry.body } : {}),
        });
    }
    return pullRequests;
}
/** The change's current integration PASS, from the workflows review status service. */
async function integrationPass(deps, root, change) {
    const reviews = deps.reviews();
    if (reviews?.integrationPass === undefined)
        return false;
    return reviews.integrationPass(root, change);
}
async function readEntry(deps, root, repository, token, pullRequest, signal) {
    const split = pullRequestKind(pullRequest.headRefName);
    const [reviews, comments, checks, presentation, approval, monitor] = await Promise.all([
        readReviews(deps.api, repository, token, pullRequest.number, signal),
        readComments(deps.api, repository, token, pullRequest.number, signal),
        readChecks(deps.api, repository, token, pullRequest.headRefOid, signal),
        readPresentation(root, pullRequest.number),
        readApproval(root, pullRequest.number),
        readMonitorRecord(root, pullRequest.number),
    ]);
    let receipt = 'missing';
    let integration = false;
    let integrationStatus;
    let dependencyAssessment;
    if (split !== undefined && split.kind !== 'dependency') {
        const receipts = deps.receipts();
        if (receipts !== undefined) {
            // The archive-only H2 inherits its H1 adoption evidence; the archived
            // tree no longer carries the active plan to sign.
            const receiptCommit = monitor?.archive !== undefined && pullRequest.headRefOid === monitor.archive.h2
                ? monitor.archive.h1
                : pullRequest.headRefOid;
            const verified = await receipts.verify({
                workspace: root,
                change: split.change,
                commit: receiptCommit,
                ...(signal === undefined ? {} : { signal }),
            });
            receipt = verified.ok
                ? 'match'
                : verified.reason.includes('no valid host-signed receipt')
                    ? 'missing'
                    : 'mismatch';
        }
        const changeWorkspace = await resolveChangeWorkspace({
            root,
            change: split.change,
            git: deps.git,
            ...(signal === undefined ? {} : { signal }),
        });
        integration = await integrationPass(deps, changeWorkspace, split.change);
        const reviewsService = deps.reviews();
        if (reviewsService?.integrationStatus !== undefined) {
            integrationStatus = await reviewsService
                .integrationStatus(changeWorkspace, split.change)
                .catch(() => undefined);
        }
    }
    else if (split?.kind === 'dependency') {
        dependencyAssessment = await dependencyMergeGate(root, {
            number: pullRequest.number,
            headRefOid: pullRequest.headRefOid,
        });
    }
    return {
        pullRequest: {
            number: pullRequest.number,
            headRefName: pullRequest.headRefName,
            headRefOid: pullRequest.headRefOid,
            baseRefName: pullRequest.baseRefName,
            author: pullRequest.author,
            headRepositoryOwner: pullRequest.headRepositoryOwner,
            mergeable: pullRequest.mergeable,
            ...(pullRequest.body === undefined ? {} : { body: pullRequest.body }),
        },
        reviews,
        comments,
        checks,
        ...(presentation === undefined ? {} : { presentation }),
        ...(approval === undefined ? {} : { approval }),
        ...(monitor === undefined ? {} : { monitor }),
        receipt,
        integration,
        ...(dependencyAssessment === undefined ? {} : { dependencyAssessment }),
        ...(integrationStatus === undefined ? {} : { integrationStatus }),
    };
}
async function identityOf(root) {
    const identity = await readIdentity(root);
    if (identity === undefined) {
        fail('the app and owner identities are not recorded in this checkout; run backlog_admin with action "bootstrap" from the main checkout');
    }
    return identity;
}
/** The snapshot the pure planner reads, plus the data needed by the write actions. */
async function readSnapshot(deps, root, token, repository, signal) {
    const identity = await identityOf(root);
    const pullRequests = await listOpenPullRequests(deps, root, token, signal);
    const entries = [];
    for (const pullRequest of pullRequests) {
        entries.push(await readEntry(deps, root, repository, token, pullRequest, signal));
    }
    return { identity, entries };
}
/**
 * Read one pull request and the decision the current state supports. Every
 * public write starts here: the head, the reviews, the remarks, the checks, the
 * receipt, the author, and the head repository are read again, so a write can
 * never act on a state the planner would refuse.
 */
async function readLive(deps, root, repository, token, number, now, signal) {
    const identity = await identityOf(root);
    const pullRequests = await listOpenPullRequests(deps, root, token, signal);
    const pullRequest = pullRequests.find((entry) => entry.number === number);
    if (pullRequest === undefined)
        fail(`pull request #${String(number)} is not open`);
    const entry = await readEntry(deps, root, repository, token, pullRequest, signal);
    const decision = decideEntry(entry, {
        entries: [entry],
        identity: { ownerLogin: identity.ownerLogin, appLogin: identity.appLogin },
        repository,
        now,
    });
    return { identity, entry, decision };
}
// ---------------------------------------------------------------------------
// Host tool
// ---------------------------------------------------------------------------
function requireReceipts(deps) {
    const receipts = deps.receipts();
    if (receipts === undefined) {
        fail('the workflows automation receipt service is unavailable; enable the dsh-studio-workflows row and start a fresh session');
    }
    return receipts;
}
function pullRequestNumber(args) {
    const value = args.pullRequest;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
        fail('a positive pullRequest number is required');
    }
    return value;
}
/**
 * The monitor tool: scan, present, approve, archive, merge, update, unarchive,
 * and escalate. Every GitHub read and write uses the app installation token;
 * the review facts come from the reads, never from the model arguments.
 */
export function buildMonitorTool(deps) {
    const readConfig = deps.readConfig ?? readBacklogConfig;
    const now = deps.now ?? Date.now;
    return {
        name: 'backlog_monitor',
        description: 'Run the automation monitor steps. "scan" reads every open automation pull request and reports the planned action for each, including the ignored app/foreign/stale reviews, and read-only release observation for any unfinished daily release; "present" posts and records the head the owner must review; "approve" records the owner\'s APPROVED review and signs the workflows receipt; "review" returns the explicit integration-review start an approved implementation head needs; "archive" prepares/commits the archive after the standard shell `openspec archive` command; "merge" merges only an owner-approved head with green checks; "update" fetches the live base, resolves a conflict by an ordinary base merge, and hands a remark to the agent; "unarchive" restores the change after a late remark; "escalate" tells the owner once. The scan never builds, pushes, initiates releases, or merges release pull requests. It never force-pushes and never writes a review verdict.',
        parameters: {
            action: {
                type: 'string',
                required: true,
                enum: [
                    'scan',
                    'present',
                    'approve',
                    'review',
                    'archive',
                    'merge',
                    'update',
                    'unarchive',
                    'escalate',
                    'commit-archive',
                    'confirm-reply',
                ],
                description: 'Which monitor step to run.',
            },
            pullRequest: { type: 'integer', description: 'Pull-request number.' },
            runId: {
                type: 'string',
                description: 'The run that holds the checkout lock (update/archive).',
            },
            h1: { type: 'string', description: 'The owner-approved pre-archive head (archive commit).' },
        },
        output: OUTPUT,
        async execute(args, exec) {
            if (!isRecord(args))
                fail('arguments must be an object');
            const action = typeof args.action === 'string' ? args.action : '';
            const root = deps.resolveRoot(exec);
            const config = readConfig(root);
            const signal = exec.signal;
            let token = await deps.token(root, signal);
            const refreshToken = async () => {
                token = await deps.token(root, signal);
                return token;
            };
            const repository = await repositoryOf(deps, root, token, config, signal);
            if (action === 'scan') {
                const { identity, entries } = await readSnapshot(deps, root, token, repository, signal);
                const legacyConversions = [];
                for (const entry of entries) {
                    const archive = entry.monitor?.archive;
                    if (archive === undefined)
                        continue;
                    const legacy = legacyH1Approval(entry, {
                        ownerLogin: identity.ownerLogin,
                        appLogin: identity.appLogin,
                    });
                    if (legacy === undefined || entry.monitor === undefined)
                        continue;
                    const parents = await deps.git.run('git', ['rev-list', '--parents', '-n', '1', archive.h2], { cwd: root, ...(signal === undefined ? {} : { signal }) });
                    const ids = parents.stdout
                        .trim()
                        .split(/\s+/u)
                        .filter((value) => value !== '');
                    if (parents.exitCode !== 0 ||
                        ids.length !== 2 ||
                        ids[0] !== archive.h2 ||
                        ids[1] !== archive.h1) {
                        continue;
                    }
                    const receipts = deps.receipts();
                    if (receipts !== undefined) {
                        try {
                            const verified = await receipts.verify({
                                workspace: root,
                                change: archive.change,
                                commit: archive.h1,
                                ...(signal === undefined ? {} : { signal }),
                            });
                            if (!verified.ok)
                                continue;
                        }
                        catch {
                            continue;
                        }
                    }
                    await writePresentation(root, entry.pullRequest.number, {
                        headSha: archive.h1,
                        presentedAt: legacy.submittedAt,
                        ...(entry.presentation?.commentId === undefined
                            ? {}
                            : { commentId: entry.presentation.commentId }),
                    });
                    await writeApproval(root, entry.pullRequest.number, {
                        reviewId: legacy.id,
                        commitSha: archive.h1,
                        approvedAt: legacy.submittedAt,
                    });
                    await writeMonitorRecord(root, entry.pullRequest.number, {
                        ...entry.monitor,
                        processedReviews: [...new Set([...(entry.monitor.processedReviews ?? []), legacy.id])],
                    });
                    legacyConversions.push({
                        pullRequest: entry.pullRequest.number,
                        from: archive.h2,
                        to: archive.h1,
                        reviewId: legacy.id,
                    });
                }
                // Count one distinct completed failed check-attempt per head; repeated
                // polls of the same attempt and multiple jobs of one attempt are one.
                for (const entry of entries) {
                    const state = entry.monitor ?? {};
                    if (foreignPullRequest(entry, {
                        entries,
                        identity: { ownerLogin: identity.ownerLogin, appLogin: identity.appLogin },
                        repository,
                        now: now(),
                    }) !== undefined) {
                        continue;
                    }
                    if (monitorChecksGreen(entry.checks)) {
                        if ((state.failures ?? 0) !== 0 || state.failureKey !== undefined) {
                            await writeMonitorRecord(root, entry.pullRequest.number, {
                                ...state,
                                failures: 0,
                                failureKey: undefined,
                                escalatedAt: undefined,
                            });
                        }
                        continue;
                    }
                    const failed = failedAttemptKeys(entry.checks, entry.pullRequest.headRefOid);
                    if (failed.length > 0) {
                        const attemptKey = failed.join('|');
                        if (state.failureKey === attemptKey)
                            continue;
                        await writeMonitorRecord(root, entry.pullRequest.number, {
                            ...state,
                            failures: (state.failures ?? 0) + 1,
                            failureKey: attemptKey,
                        });
                    }
                }
                // Renew the installation credential at the next operation boundary.
                await refreshToken();
                const refreshed = await readSnapshot(deps, root, token, repository, signal);
                const decisions = planMonitor({
                    entries: refreshed.entries,
                    identity: {
                        ownerLogin: refreshed.identity.ownerLogin,
                        appLogin: refreshed.identity.appLogin,
                    },
                    repository,
                    now: now(),
                });
                // Reconcile tracked pull requests that left the open list: confirm a
                // merged transition (resuming partial label updates) or record closure
                // without merging, then remember the reconciled state.
                const trackedReconciled = [];
                const openNumbers = new Set(refreshed.entries.map((entry) => entry.pullRequest.number));
                for (const tracked of await listMonitorRecords(root)) {
                    if (openNumbers.has(tracked.pullRequest))
                        continue;
                    if (tracked.record.mergedAt !== undefined || tracked.record.closedAt !== undefined) {
                        continue;
                    }
                    const viewed = await deps.gh.run('gh', [
                        'pr',
                        'view',
                        String(tracked.pullRequest),
                        '--json',
                        'state,mergedAt,headRefName,body',
                    ], { cwd: root, env: appTokenEnv(token), ...(signal === undefined ? {} : { signal }) });
                    if (viewed.exitCode !== 0) {
                        await appendJournalEntry(root, {
                            kind: 'incident',
                            key: `tracked/${String(tracked.pullRequest)}`,
                            phase: 'attempted',
                            data: { pullRequest: tracked.pullRequest, error: firstLine(viewed.stderr) },
                        });
                        trackedReconciled.push({
                            pullRequest: tracked.pullRequest,
                            state: 'unreadable',
                            error: firstLine(viewed.stderr),
                        });
                        continue;
                    }
                    const live = parseJson(viewed.stdout, 'gh pr view');
                    if (!isRecord(live) || typeof live.state !== 'string')
                        continue;
                    if (live.state === 'MERGED') {
                        const mergedAt = typeof live.mergedAt === 'string' ? live.mergedAt : new Date(now()).toISOString();
                        const head = typeof live.headRefName === 'string' ? live.headRefName : '';
                        const issues = coveredIssuesOf(typeof live.body === 'string' ? live.body : undefined);
                        await appendJournalEntry(root, {
                            kind: 'merge',
                            key: `tracked-pr/${String(tracked.pullRequest)}`,
                            phase: 'confirmed',
                            issue: issues[0],
                            data: {
                                pullRequest: tracked.pullRequest,
                                state: 'MERGED',
                                mergedAt,
                                head,
                                issues,
                            },
                        });
                        const transitions = [];
                        const kind = head.startsWith('automation/change/')
                            ? 'proposal'
                            : head.startsWith('automation/impl/')
                                ? 'implementation'
                                : undefined;
                        if (kind !== undefined) {
                            for (const issue of issues) {
                                try {
                                    await refreshToken();
                                    const transition = kind === 'proposal'
                                        ? await transitionIssueLabels({
                                            root,
                                            issue,
                                            add: [config.labels.applyReady],
                                            remove: [],
                                            token,
                                            gh: deps.gh,
                                            ...(signal === undefined ? {} : { signal }),
                                        })
                                        : await transitionIssueLabels({
                                            root,
                                            issue,
                                            add: [config.labels.applyDone],
                                            remove: [
                                                config.labels.apply,
                                                config.labels.applyReady,
                                                config.labels.changeApplying,
                                            ],
                                            token,
                                            gh: deps.gh,
                                            ...(signal === undefined ? {} : { signal }),
                                        });
                                    transitions.push({ issue, action: transition.action });
                                }
                                catch (error) {
                                    transitions.push({
                                        issue,
                                        error: error instanceof Error ? error.message : String(error),
                                    });
                                }
                            }
                        }
                        await writeMonitorRecord(root, tracked.pullRequest, {
                            ...tracked.record,
                            mergedAt,
                        });
                        trackedReconciled.push({
                            pullRequest: tracked.pullRequest,
                            state: 'MERGED',
                            transitions,
                        });
                    }
                    else if (live.state === 'CLOSED') {
                        await appendJournalEntry(root, {
                            kind: 'merge',
                            key: `tracked-pr/${String(tracked.pullRequest)}`,
                            phase: 'refused',
                            data: { pullRequest: tracked.pullRequest, state: 'CLOSED' },
                        });
                        await writeMonitorRecord(root, tracked.pullRequest, {
                            ...tracked.record,
                            closedAt: new Date(now()).toISOString(),
                        });
                        trackedReconciled.push({ pullRequest: tracked.pullRequest, state: 'CLOSED' });
                    }
                }
                // Deliver every outstanding owner remark to the original issue session(s)
                // whose exact backlinks the pull-request body names.
                const remarkDeliveries = [];
                const session = deps.sessions?.();
                if (session !== undefined &&
                    decisions.some((decision) => (decision.remarks ?? []).length > 0)) {
                    const bindings = await listIssueBindings(root);
                    for (const entry of refreshed.entries) {
                        const decision = decisions.find((candidate) => candidate.number === entry.pullRequest.number);
                        const remarks = decision?.remarks ?? [];
                        if (remarks.length === 0)
                            continue;
                        const covered = coveredIssuesOf(entry.pullRequest.body);
                        const coveredBindings = covered
                            .map((issue) => bindings.find((candidate) => candidate.issue === issue && candidate.repository === repository))
                            .filter((binding) => binding !== undefined);
                        const sharedChange = coveredBindings.length > 1 &&
                            coveredBindings.every((binding) => binding.change !== undefined &&
                                binding.change === coveredBindings[0]?.change &&
                                binding.coordinator !== undefined &&
                                binding.coordinator === coveredBindings[0]?.coordinator)
                            ? coveredBindings[0]?.change
                            : undefined;
                        const coordinatorSession = coveredBindings[0]?.coordinator;
                        const targets = sharedChange !== undefined
                            ? coveredBindings.filter((binding) => binding.sessionId === coordinatorSession)
                            : coveredBindings;
                        for (const binding of targets) {
                            const issue = binding.issue;
                            if (binding.status === 'suspended' || binding.sessionId === undefined) {
                                continue;
                            }
                            for (const remark of remarks) {
                                try {
                                    const result = await deliverIssueWork({
                                        root,
                                        repository,
                                        issue,
                                        stage: 'remark',
                                        event: `${remark.id}@${remark.revision}`,
                                        prompt: [
                                            `Owner remark on pull request #${String(entry.pullRequest.number)} (${remark.reason}) for issue #${String(issue)}:`,
                                            remark.body ?? '(review state change)',
                                            `Address it in context and include this confirmation marker in the reply: ${replyMarker(remark)}`,
                                        ].join(' '),
                                        session,
                                        ...(signal === undefined ? {} : { signal }),
                                        now,
                                    });
                                    remarkDeliveries.push({
                                        pullRequest: entry.pullRequest.number,
                                        issue,
                                        remarkId: remark.id,
                                        status: result.status,
                                        repeated: result.repeated,
                                    });
                                }
                                catch (error) {
                                    remarkDeliveries.push({
                                        pullRequest: entry.pullRequest.number,
                                        issue,
                                        remarkId: remark.id,
                                        error: error instanceof Error ? error.message : String(error),
                                    });
                                }
                            }
                        }
                    }
                }
                const issueEvents = await readAllPages({
                    api: deps.api,
                    token,
                    path: `/repos/${repository}/issues/events`,
                    what: 'the issue label events',
                    ...(signal === undefined ? {} : { signal }),
                });
                const requestLabels = new Map([
                    [config.labels.explore, 'explore'],
                    [config.labels.propose, 'propose'],
                    [config.labels.apply, 'apply'],
                ]);
                const issueRequests = [];
                const deliveries = [];
                const seen = new Set();
                for (const event of issueEvents) {
                    if (event.event !== 'labeled')
                        continue;
                    const label = isRecord(event.label) && typeof event.label.name === 'string' ? event.label.name : '';
                    const stage = requestLabels.get(label);
                    if (stage === undefined)
                        continue;
                    const actor = isRecord(event.actor) && typeof event.actor.login === 'string' ? event.actor.login : '';
                    if (actor !== refreshed.identity.ownerLogin)
                        continue;
                    const issue = isRecord(event.issue) && typeof event.issue.number === 'number'
                        ? event.issue.number
                        : undefined;
                    if (issue === undefined || issue <= 0)
                        continue;
                    const eventId = String(typeof event.id === 'number' || typeof event.id === 'string'
                        ? event.id
                        : `${label}:${typeof event.created_at === 'string' ? event.created_at : ''}`);
                    const key = `${String(issue)}:${eventId}`;
                    if (seen.has(key))
                        continue;
                    seen.add(key);
                    issueRequests.push({ issue, stage, eventId, label, actor });
                    try {
                        const schedule = deps.schedule?.();
                        if (schedule !== undefined) {
                            await ensureIssueTask({
                                root,
                                registryRoot: root,
                                repository,
                                issue,
                                schedule,
                                ...(signal === undefined ? {} : { signal }),
                                now,
                            });
                        }
                        const session = deps.sessions?.();
                        if (session !== undefined) {
                            const url = `https://github.com/${repository}/issues/${String(issue)}`;
                            const delivery = await deliverIssueWork({
                                root,
                                repository,
                                issue,
                                stage,
                                event: eventId,
                                prompt: `The owner requested openspec-${stage === 'apply' ? 'apply' : stage} for issue ${url}. Read the issue and its full discussion and follow the ${stage} protocol.`,
                                session,
                                ...(signal === undefined ? {} : { signal }),
                                now,
                            });
                            deliveries.push({ issue, stage, eventId, ...delivery });
                        }
                        const binding = await readIssueBinding(root, issue);
                        if (binding !== undefined &&
                            !binding.stageHistory.some((entry) => entry.stage === stage && entry.event === eventId)) {
                            await recordIssueStage({
                                root,
                                issue,
                                stage,
                                event: eventId,
                                status: 'requested',
                                now,
                            });
                        }
                    }
                    catch (error) {
                        deliveries.push({
                            issue,
                            stage,
                            eventId,
                            error: error instanceof Error ? error.message : String(error),
                        });
                    }
                }
                const releases = [];
                try {
                    const releaseState = await readReleaseState(root);
                    if (releaseState !== undefined) {
                        try {
                            const observed = await observeRelease({
                                root,
                                git: deps.git,
                                gh: deps.gh,
                                token,
                                repository,
                                state: releaseState,
                                now: now(),
                                ...(signal === undefined ? {} : { signal }),
                            });
                            const decisionState = observed.state ?? releaseState;
                            const releaseDecision = releaseMonitorDecision(decisionState, now());
                            releases.push({
                                phase: decisionState.phase,
                                decision: releaseDecision.decision,
                                reason: releaseDecision.reason,
                                observation: {
                                    found: observed.found,
                                    phase: observed.phase,
                                    reason: observed.reason,
                                    tag: observed.tag,
                                    release: observed.release,
                                    workflowRun: observed.workflowRun,
                                    issues: observed.issues,
                                    recoveryStage: observed.recoveryStage,
                                    incident: observed.incident,
                                    uncertain: observed.uncertain,
                                },
                            });
                        }
                        catch (error) {
                            releases.push({
                                phase: releaseState.phase,
                                decision: 'observe',
                                error: error instanceof Error ? error.message : String(error),
                            });
                        }
                    }
                }
                catch (error) {
                    releases.push({
                        error: error instanceof Error ? error.message : String(error),
                    });
                }
                return {
                    repository,
                    decisions,
                    issueRequests,
                    deliveries,
                    legacyConversions,
                    trackedReconciled,
                    remarkDeliveries,
                    releases,
                };
            }
            const number = pullRequestNumber(args);
            // Every public write re-reads the authoritative state first: the head, the
            // reviews, the remarks, the checks, the receipt, the author, and the head
            // repository decided here, not at the earlier read.
            const live = await readLive(deps, root, repository, token, number, now(), signal);
            await refreshToken();
            const refusal = (attempt) => ({
                ok: false,
                reason: `the monitor plans "${live.decision.action}" for #${String(number)} (${live.decision.reasons.join('; ')}); nothing was ${attempt}`,
            });
            const records = live.entry.monitor;
            if (action === 'present') {
                if (live.decision.action !== 'present')
                    return refusal('presented');
                const head = live.entry.pullRequest.headRefOid;
                await refreshToken();
                const response = await deps.api.request({
                    method: 'POST',
                    path: `/repos/${repository}/issues/${String(number)}/comments`,
                    token,
                    body: {
                        body: `The automation presented head ${head} for the owner's review. Approve this commit with the standard GitHub review.`,
                    },
                    ...(signal === undefined ? {} : { signal }),
                });
                if (response.status !== 201 || typeof response.data.id !== 'number') {
                    fail(`the presentation comment on #${String(number)} could not be posted (HTTP ${String(response.status)})`);
                }
                const record = {
                    headSha: head,
                    presentedAt: new Date(now()).toISOString(),
                    commentId: response.data.id,
                };
                await writePresentation(root, number, record);
                return { presented: record };
            }
            if (action === 'approve') {
                if (live.decision.action !== 'approve')
                    return refusal('recorded');
                const pullRequest = live.entry.pullRequest;
                const split = pullRequestKind(pullRequest.headRefName);
                if (split === undefined)
                    fail(`pull request #${String(number)} has an unknown automation branch prefix`);
                const accepted = acceptedMonitorApproval({
                    reviews: live.entry.reviews,
                    presentation: live.entry.presentation,
                    ownerLogin: live.identity.ownerLogin,
                    appLogin: live.identity.appLogin,
                });
                if (accepted === undefined) {
                    return {
                        ok: false,
                        reason: 'no APPROVED review by the repository owner on the presented head after its presentation; nothing was recorded',
                    };
                }
                if (split.kind === 'dependency') {
                    await writeApproval(root, number, {
                        reviewId: accepted.id,
                        commitSha: accepted.commitId,
                        approvedAt: accepted.submittedAt,
                    });
                    await writeMonitorRecord(root, number, {
                        ...records,
                        processedReviews: [...new Set([...(records?.processedReviews ?? []), accepted.id])],
                        remarksProcessedAt: accepted.submittedAt,
                    });
                    return { ok: true, reviewId: accepted.id };
                }
                // The archive commit (H2) or the recorded head awaiting its merge is
                // approved as the merge permission only: the receipt was checked before
                // the archive and the plan no longer sits at the active change directory,
                // so an archived head never re-signs a plan digest.
                const archiveRecord = records?.archive;
                if (archiveRecord !== undefined &&
                    pullRequest.headRefOid === (archiveRecord.branchHead ?? archiveRecord.h2)) {
                    await writeApproval(root, number, {
                        reviewId: accepted.id,
                        commitSha: accepted.commitId,
                        approvedAt: accepted.submittedAt,
                    });
                    await writeMonitorRecord(root, number, {
                        ...records,
                        processedReviews: [...new Set([...(records?.processedReviews ?? []), accepted.id])],
                        remarksProcessedAt: accepted.submittedAt,
                    });
                    return { ok: true, reviewId: accepted.id };
                }
                // The head may be a pull-request branch this checkout has not fetched.
                const fetched = await deps.git.run('git', ['fetch', '--quiet', 'origin', pullRequest.headRefName], { cwd: root, env: pushEnvironment(token), ...(signal === undefined ? {} : { signal }) });
                if (fetched.exitCode !== 0) {
                    fail(`the pull-request head could not be fetched: ${firstLine(fetched.stderr)}`);
                }
                // A current receipt for this head needs no second signing; a re-planned
                // head signs the plan the owner just approved.
                const verified = await requireReceipts(deps).verify({
                    workspace: root,
                    change: split.change,
                    commit: pullRequest.headRefOid,
                    ...(signal === undefined ? {} : { signal }),
                });
                const issued = verified.ok
                    ? { ok: true, digest: verified.digest }
                    : await requireReceipts(deps).issue({
                        workspace: root,
                        change: split.change,
                        presentation: {
                            headSha: accepted.commitId,
                            presentedAt: live.entry.presentation?.presentedAt ?? '',
                        },
                        reviews: live.entry.reviews,
                        checks: live.entry.checks,
                        ownerLogin: live.identity.ownerLogin,
                        appLogin: live.identity.appLogin,
                        ...(signal === undefined ? {} : { signal }),
                    });
                if (!issued.ok)
                    return issued;
                // The approval names the review's own commit, which the decision above
                // proved is the current head; a later head is never covered by it.
                await writeApproval(root, number, {
                    reviewId: accepted.id,
                    commitSha: accepted.commitId,
                    approvedAt: accepted.submittedAt,
                });
                await writeMonitorRecord(root, number, {
                    ...records,
                    processedReviews: [...new Set([...(records?.processedReviews ?? []), accepted.id])],
                    remarksProcessedAt: accepted.submittedAt,
                });
                return { ok: true, digest: issued.digest, reviewId: accepted.id };
            }
            if (action === 'escalate') {
                if (live.decision.action === 'ignore')
                    return refusal('escalated');
                if (records?.escalatedAt !== undefined) {
                    return { escalated: false, reason: 'this pull request was already escalated once' };
                }
                await refreshToken();
                const response = await deps.api.request({
                    method: 'POST',
                    path: `/repos/${repository}/issues/${String(number)}/comments`,
                    token,
                    body: {
                        body: `The automation escalated pull request #${String(number)} once: it is stalled or its checks failed twice. The owner action is a review or a new instruction.`,
                    },
                    ...(signal === undefined ? {} : { signal }),
                });
                if (response.status !== 201) {
                    fail(`the escalation comment on #${String(number)} could not be posted (HTTP ${String(response.status)})`);
                }
                await writeMonitorRecord(root, number, {
                    ...records,
                    escalatedAt: new Date(now()).toISOString(),
                });
                return { escalated: true };
            }
            const pullRequest = live.entry.pullRequest;
            if (action === 'confirm-reply') {
                const pending = (live.decision.remarks ?? []).filter((remark) => !remarkReplyConfirmed(live.entry, remark, live.identity.appLogin));
                const confirmed = (live.decision.remarks ?? []).filter((remark) => remarkReplyConfirmed(live.entry, remark, live.identity.appLogin));
                if (confirmed.length > 0) {
                    await writeMonitorRecord(root, number, {
                        ...records,
                        processedRemarks: {
                            ...(records?.processedRemarks ?? {}),
                            ...Object.fromEntries(confirmed.map((remark) => [remark.id, remark.revision])),
                        },
                    });
                    const coveredIssues = coveredIssuesOf(pullRequest.body);
                    for (const issue of coveredIssues) {
                        const binding = await readIssueBinding(root, issue);
                        if (binding === undefined)
                            continue;
                        const newReplies = confirmed.flatMap((remark) => {
                            const marker = replyMarker(remark);
                            const reply = live.entry.comments.find((comment) => isAppLogin(comment.login, live.identity.appLogin) &&
                                (comment.body ?? '').includes(marker));
                            if (reply === undefined)
                                return [];
                            const threadId = String(reply.threadId ?? reply.inReplyTo ?? reply.id);
                            return binding.replies.some((existing) => existing.threadId === threadId && existing.appReplyId === String(reply.id))
                                ? []
                                : [{ threadId, appReplyId: String(reply.id) }];
                        });
                        if (newReplies.length > 0) {
                            await updateIssueBinding(root, issue, (current) => ({
                                ...current,
                                replies: [...current.replies, ...newReplies],
                                updatedAt: new Date(now()).toISOString(),
                            }));
                        }
                    }
                }
                return {
                    ok: pending.length === 0,
                    confirmed: confirmed.map((remark) => remark.id),
                    pending: pending.map((remark) => ({
                        id: remark.id,
                        revision: remark.revision,
                        marker: replyMarker(remark),
                    })),
                };
            }
            if (action === 'merge') {
                // Only a current merge decision writes: an unprocessed remark, a
                // dismissed review, a missing receipt, or an absent check set refuses
                // here and never reaches `gh pr merge`.
                if (live.decision.action !== 'merge')
                    return refusal('merged');
                const archiveRecord = records?.archive;
                if (archiveRecord !== undefined && pullRequest.headRefOid === archiveRecord.h2) {
                    const parents = await deps.git.run('git', ['rev-list', '--parents', '-n', '1', archiveRecord.h2], { cwd: root, ...(signal === undefined ? {} : { signal }) });
                    const ids = parents.stdout
                        .trim()
                        .split(/\s+/u)
                        .filter((value) => value !== '');
                    if (parents.exitCode !== 0 ||
                        ids.length !== 2 ||
                        ids[0] !== archiveRecord.h2 ||
                        ids[1] !== archiveRecord.h1) {
                        return {
                            ok: false,
                            reason: `the archive head is not the exact archive-only successor of H1 (${archiveRecord.h1} -> ${archiveRecord.h2}); merge refused`,
                        };
                    }
                }
                await refreshToken();
                if (live.decision.kind === 'implementation') {
                    const change = live.decision.change;
                    if (change === undefined) {
                        return { ok: false, reason: 'the implementation merge names no change; merge refused' };
                    }
                    const gate = deps.mergeGate?.();
                    if (gate === undefined) {
                        return {
                            ok: false,
                            reason: 'the workflows merge gate service is unavailable; no merge was executed',
                        };
                    }
                    const viewed = await deps.gh.run('gh', [
                        'pr',
                        'view',
                        String(number),
                        '--json',
                        'headRefName,headRefOid,baseRefName,baseRefOid,state',
                    ], {
                        cwd: root,
                        env: appTokenEnv(token),
                        ...(signal === undefined ? {} : { signal }),
                    });
                    const livePr = viewed.exitCode === 0 ? parseJson(viewed.stdout, 'gh pr view') : undefined;
                    if (!isRecord(livePr) ||
                        livePr.state !== 'OPEN' ||
                        livePr.headRefName !== pullRequest.headRefName ||
                        livePr.baseRefName !== pullRequest.baseRefName ||
                        typeof livePr.headRefOid !== 'string' ||
                        typeof livePr.baseRefOid !== 'string' ||
                        !COMMIT.test(livePr.headRefOid) ||
                        !COMMIT.test(livePr.baseRefOid)) {
                        return {
                            ok: false,
                            reason: 'the live pull-request source and base heads could not be read immediately before the merge; merge refused',
                        };
                    }
                    if (livePr.headRefOid !== pullRequest.headRefOid) {
                        return {
                            ok: false,
                            reason: 'the pull-request source head moved after the decision; re-scan before merging',
                        };
                    }
                    const fetched = await deps.git.run('git', ['fetch', '--quiet', 'origin', livePr.baseRefName], {
                        cwd: root,
                        env: pushEnvironment(token),
                        ...(signal === undefined ? {} : { signal }),
                    });
                    if (fetched.exitCode !== 0) {
                        return {
                            ok: false,
                            reason: 'the live target base could not be fetched before the merge; merge refused',
                        };
                    }
                    const localBranch = await deps.git.run('git', ['rev-parse', `refs/heads/${livePr.headRefName}`], { cwd: root, ...(signal === undefined ? {} : { signal }) });
                    if (localBranch.exitCode !== 0 || localBranch.stdout.trim() !== livePr.headRefOid) {
                        return {
                            ok: false,
                            reason: 'the local implementation branch does not match the live pull-request head; fetch and recheck before merging',
                        };
                    }
                    const remoteBase = await deps.git.run('git', ['rev-parse', `refs/remotes/origin/${livePr.baseRefName}`], { cwd: root, ...(signal === undefined ? {} : { signal }) });
                    if (remoteBase.exitCode !== 0 || remoteBase.stdout.trim() !== livePr.baseRefOid) {
                        return {
                            ok: false,
                            reason: 'the live target base moved after the pull-request read; recheck the live pair and retry',
                        };
                    }
                    const changeWorkspace = await resolveChangeWorkspace({
                        root,
                        change,
                        git: deps.git,
                        ...(signal === undefined ? {} : { signal }),
                    });
                    const authorized = await gate.authorize({
                        workspace: changeWorkspace,
                        change,
                        branch: livePr.headRefName,
                        base: `origin/${livePr.baseRefName}`,
                    });
                    if (!authorized.ok)
                        return { ok: false, reason: authorized.reason };
                }
                const merged = await deps.gh.run('gh', ['pr', 'merge', String(number), '--merge', '--match-head-commit', pullRequest.headRefOid], {
                    cwd: root,
                    env: appTokenEnv(token),
                    ...(signal === undefined ? {} : { signal }),
                });
                if (merged.exitCode !== 0) {
                    const detail = `${merged.stdout} ${merged.stderr}`.trim();
                    if (/required approving review|review is required|dismissed|protected branch|required status check|merging is blocked|branch protection|not mergeable/iu.test(detail)) {
                        return {
                            ok: false,
                            reason: `incompatible repository protection for pull request #${String(number)} (${firstLine(detail)}); the approved H1 cannot authorize the archive-only H2 and the automation did not bypass it`,
                        };
                    }
                    fail(`pull request #${String(number)} could not be merged: ${firstLine(merged.stderr)}`);
                }
                const viewed = await deps.gh.run('gh', ['pr', 'view', String(number), '--json', 'state,body'], {
                    cwd: root,
                    env: appTokenEnv(token),
                    ...(signal === undefined ? {} : { signal }),
                });
                const confirmedMerge = viewed.exitCode === 0 ? parseJson(viewed.stdout, 'gh pr view') : undefined;
                if (!isRecord(confirmedMerge) || confirmedMerge.state !== 'MERGED') {
                    return {
                        ok: false,
                        reason: `the merge of pull request #${String(number)} is not confirmed by GitHub; issue transitions stay pending`,
                    };
                }
                const body = typeof confirmedMerge.body === 'string' ? confirmedMerge.body : '';
                const covered = body
                    .split(/\r?\n/u)
                    .map((line) => /^Refs #(\d+)$/u.exec(line.trim())?.[1])
                    .filter((value) => value !== undefined)
                    .map(Number);
                if (live.decision.kind === 'proposal' && live.decision.change !== undefined) {
                    const fetchedTarget = await deps.git.run('git', ['fetch', '--quiet', 'origin', 'main'], {
                        cwd: root,
                        ...(signal === undefined ? {} : { signal }),
                    });
                    const planOnTarget = fetchedTarget.exitCode === 0
                        ? await deps.git.run('git', [
                            'cat-file',
                            '-e',
                            `origin/main:openspec/changes/${live.decision.change}/proposal.md`,
                        ], { cwd: root })
                        : fetchedTarget;
                    if (planOnTarget.exitCode !== 0) {
                        return {
                            ok: false,
                            reason: `the merged proposal plan of "${live.decision.change}" is not confirmed on the fetched target; readiness labels stay pending`,
                        };
                    }
                }
                const transitions = [];
                for (const issue of covered) {
                    try {
                        await refreshToken();
                        const transition = live.decision.kind === 'proposal'
                            ? await transitionIssueLabels({
                                root,
                                issue,
                                add: [config.labels.applyReady],
                                remove: [],
                                token,
                                gh: deps.gh,
                                ...(signal === undefined ? {} : { signal }),
                            })
                            : await transitionIssueLabels({
                                root,
                                issue,
                                add: [config.labels.applyDone],
                                remove: [
                                    config.labels.apply,
                                    config.labels.applyReady,
                                    config.labels.changeApplying,
                                ],
                                token,
                                gh: deps.gh,
                                ...(signal === undefined ? {} : { signal }),
                            });
                        transitions.push({ issue, action: transition.action });
                    }
                    catch (error) {
                        transitions.push({
                            issue,
                            error: error instanceof Error ? error.message : String(error),
                        });
                    }
                }
                return { ok: true, merged: number, transitions };
            }
            if (action === 'review') {
                if (live.decision.action !== 'review')
                    return refusal('started');
                const change = live.decision.change;
                if (change === undefined || live.decision.kind !== 'implementation') {
                    return { ok: false, reason: 'only an implementation head starts an integration review' };
                }
                return {
                    ok: true,
                    change,
                    branch: implementationBranch(change),
                    reviewStart: { definition: 'integration-review', change },
                    command: `workflows(action: "start", definitionId: "integration-review", change: "${change}")`,
                    next: 'after the review settles, scan again; the archive stays blocked until its current PASS',
                };
            }
            if (action === 'update') {
                if (live.decision.action !== 'update')
                    return refusal('updated');
                const change = live.decision.change;
                if (change === undefined) {
                    return { ok: false, reason: 'the update does not identify one change' };
                }
                const dependency = live.decision.kind === 'dependency';
                const gate = deps.mergeGate?.();
                if (!dependency && gate === undefined) {
                    return {
                        ok: false,
                        reason: 'the workflows merge gate service is unavailable; no base update was attempted',
                    };
                }
                const runId = typeof args.runId === 'string' ? args.runId.trim() : '';
                const lock = await readCheckoutLock(root);
                if (runId === '' || lock === undefined || lock.runId !== runId || lock.expiresAt <= now()) {
                    return {
                        ok: false,
                        reason: 'acquire the checkout lock with backlog_lock for this run before updating the branch; no live lock was found',
                    };
                }
                const branch = pullRequest.headRefName;
                const workspace = dependency
                    ? root
                    : await resolveChangeWorkspace({
                        root,
                        change,
                        git: deps.git,
                        ...(signal === undefined ? {} : { signal }),
                    });
                const switched = await deps.git.run('git', ['switch', branch], { cwd: workspace });
                if (switched.exitCode !== 0) {
                    fail(`the pull-request branch could not be checked out: ${firstLine(switched.stderr)}`);
                }
                // A conflict is resolved against the live base, never the remote reading
                // of an earlier scan.
                const fetched = await deps.git.run('git', [
                    'fetch',
                    '--quiet',
                    'origin',
                    `${pullRequest.baseRefName}:refs/remotes/origin/${pullRequest.baseRefName}`,
                ], { cwd: root, env: appTokenEnv(token), ...(signal === undefined ? {} : { signal }) });
                if (fetched.exitCode !== 0) {
                    fail(`the base branch could not be fetched: ${firstLine(fetched.stderr)}`);
                }
                const before = (await deps.git.run('git', ['rev-parse', 'HEAD'], { cwd: workspace })).stdout.trim();
                let head;
                let noOp;
                if (dependency) {
                    const merged = await deps.git.run('git', ['merge', '--no-ff', `origin/${pullRequest.baseRefName}`], { cwd: workspace, ...(signal === undefined ? {} : { signal }) });
                    if (merged.exitCode !== 0) {
                        await deps.git.run('git', ['merge', '--abort'], { cwd: workspace });
                        let escalated = false;
                        if (records?.escalatedAt === undefined) {
                            await refreshToken();
                            const response = await deps.api.request({
                                method: 'POST',
                                path: `/repos/${repository}/issues/${String(number)}/comments`,
                                token,
                                body: {
                                    body: `The automation escalated pull request #${String(number)} once: the dependency branch conflicts with its base and the merge was aborted without a force-push. The owner action is to resolve the conflict.`,
                                },
                                ...(signal === undefined ? {} : { signal }),
                            });
                            if (response.status === 201 || response.status === 200) {
                                await writeMonitorRecord(root, number, {
                                    ...records,
                                    escalatedAt: new Date(now()).toISOString(),
                                });
                                escalated = true;
                            }
                        }
                        return {
                            ok: false,
                            conflict: true,
                            ...(escalated ? { escalated: true } : {}),
                            reason: 'the dependency base merge conflicts; the branch was aborted and is unchanged, so the owner is escalated once instead of force-pushed',
                        };
                    }
                    head = (await deps.git.run('git', ['rev-parse', 'HEAD'], {
                        cwd: workspace,
                        ...(signal === undefined ? {} : { signal }),
                    })).stdout.trim();
                    noOp = !COMMIT.test(head) || head === before;
                }
                else {
                    const updated = await gate.baseUpdate({
                        workspace,
                        change,
                        branch,
                        base: `origin/${pullRequest.baseRefName}`,
                        ...(signal === undefined ? {} : { signal }),
                    });
                    if (!updated.ok) {
                        return {
                            ok: false,
                            ...(updated.conflict === undefined
                                ? {}
                                : { conflict: true, obligation: updated.conflict }),
                            reason: updated.conflict === undefined
                                ? updated.reason
                                : `${updated.reason}; the branch was aborted and is unchanged, so the owner must be escalated instead of force-pushed`,
                        };
                    }
                    head = updated.head;
                    noOp = !COMMIT.test(head) || updated.transition === 'no-op' || head === before;
                }
                const remark = latestRemark(live.entry, {
                    ownerLogin: live.identity.ownerLogin,
                    appLogin: live.identity.appLogin,
                });
                if (noOp) {
                    // A base merge can be a no-op. The remark content is then the whole
                    // handoff: the agent applies it on this branch, commits, and pushes.
                    return {
                        ok: true,
                        head: COMMIT.test(head) ? head : before,
                        unchanged: true,
                        remarks: live.decision.remarks ?? [],
                        ...(remark === undefined
                            ? {}
                            : {
                                fixRequired: true,
                                remark: {
                                    kind: remark.kind,
                                    at: new Date(remark.at).toISOString(),
                                    ...(remark.body === undefined ? {} : { body: remark.body }),
                                },
                                instruction: dependency
                                    ? 'the base is current; apply the remark on this branch, run the dependency checks (pnpm gen, pnpm check, pnpm gen:check, pnpm validate:repo, pnpm validate:composition, pnpm validate:installer), commit, and push normally without force'
                                    : 'the base is current; apply the remark on this branch, commit, push, and start the affected reviews again',
                            }),
                        ...(remark === undefined
                            ? {}
                            : {
                                revalidate: dependency
                                    ? {
                                        checks: [
                                            'pnpm gen',
                                            'pnpm check',
                                            'pnpm gen:check',
                                            'pnpm validate:repo',
                                            'pnpm validate:composition',
                                            'pnpm validate:installer',
                                        ],
                                    }
                                    : { change, definition: 'integration-review' },
                            }),
                    };
                }
                await refreshToken();
                const pushed = await deps.git.run('git', [
                    'push',
                    await appPushUrl({ root, git: deps.git, ...(signal === undefined ? {} : { signal }) }),
                    `refs/heads/${branch}:refs/heads/${branch}`,
                ], { cwd: workspace, env: pushEnvironment(token) });
                if (pushed.exitCode !== 0) {
                    return {
                        ok: false,
                        reason: `the updated branch could not be pushed: ${firstLine(pushed.stderr)}`,
                    };
                }
                // The archive commit stays the recorded H2: the new head awaiting the
                // owner's approval is kept beside it, so a later unarchive reverses only
                // the archive commit's own spec sync and not the base merge's changes.
                await writeMonitorRecord(root, number, {
                    ...records,
                    ...(records?.archive === undefined
                        ? {}
                        : { archive: { ...records.archive, branchHead: head } }),
                });
                return {
                    ok: true,
                    head,
                    remarks: live.decision.remarks ?? [],
                    ...(remark === undefined
                        ? {}
                        : {
                            fixRequired: true,
                            remark: {
                                kind: remark.kind,
                                at: new Date(remark.at).toISOString(),
                                ...(remark.body === undefined ? {} : { body: remark.body }),
                            },
                        }),
                    ...(remark === undefined
                        ? {}
                        : {
                            revalidate: dependency
                                ? {
                                    checks: [
                                        'pnpm gen',
                                        'pnpm check',
                                        'pnpm gen:check',
                                        'pnpm validate:repo',
                                        'pnpm validate:composition',
                                        'pnpm validate:installer',
                                    ],
                                }
                                : { change, definition: 'integration-review' },
                        }),
                };
            }
            if (action === 'unarchive' || action === 'archive' || action === 'commit-archive') {
                if (live.decision.kind === 'unknown' || live.decision.change === undefined) {
                    return { ok: false, reason: 'an unknown automation branch prefix never archives' };
                }
                if (live.decision.action !== (action === 'unarchive' ? 'unarchive' : 'archive')) {
                    return refusal('archived');
                }
                const runId = typeof args.runId === 'string' ? args.runId.trim() : '';
                if (runId === '') {
                    return {
                        ok: false,
                        reason: 'acquire the checkout lock and pass its runId before the archive work',
                    };
                }
                const io = {
                    root,
                    change: live.decision.change,
                    pullRequest: number,
                    git: deps.git,
                    gh: deps.gh,
                    receipts: requireReceipts(deps),
                    ...(deps.mergeGate?.() === undefined ? {} : { mergeGate: deps.mergeGate?.() }),
                    runId,
                    job: 'monitor',
                    token,
                    now: now(),
                    clock: now,
                    ...(signal === undefined ? {} : { signal }),
                };
                if (action === 'unarchive')
                    return unarchiveChange(io);
                const h1 = typeof args.h1 === 'string' ? args.h1 : '';
                if (action === 'commit-archive')
                    return commitArchive({ ...io, h1 });
                if (!COMMIT.test(h1)) {
                    return { ok: false, reason: 'archive needs the owner-approved h1 commit' };
                }
                return prepareArchive(io);
            }
            throw new Error('backlog monitor: action must be scan, present, approve, review, archive, commit-archive, merge, update, unarchive, or escalate');
        },
    };
}
