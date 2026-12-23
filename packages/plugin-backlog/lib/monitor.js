import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readBacklogConfig } from './config.js';
import { confirmDependencyHead, dependencyMergeGate } from './dependency.js';
import { appTokenEnv, isAppAccount, isAppLogin, } from './github.js';
import { appPushUrl, commitArchive, implementationBranch, integrationPassContractError, integrationStatusContractError, prepareArchive, pushEnvironment, readArchivePreparation, resolveChangeWorkspace, unarchiveChange, verifyArchiveCommit, } from './implementation.js';
import { deliverIssueWork, deliverSharedDecision, ensureIssueTask, recordIssueStage, } from './issue-delivery.js';
import { transitionIssueLabels, writeIssueSessionMarker } from './publisher.js';
import { attributedIssues } from './release.js';
import { statusRelease } from './release-status.js';
import { acquireLease, appendJournalEntry, listIssueBindings, listMonitorRecords, readApproval, readCheckoutLock, readIdentity, readIssueBinding, readLease, readMonitorRecord, readPresentation, reconcileExpiration, releaseLease, stateDirectory, updateIssueBinding, verifyCheckoutLock, writeApproval, writeMonitorRecord, writePresentation, } from './state.js';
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
    return body === undefined ? [] : attributedIssues(body);
}
function sameIssueSet(left, right) {
    const a = [...new Set(left)].sort((x, y) => x - y);
    const b = [...new Set(right)].sort((x, y) => x - y);
    return a.length === b.length && a.every((value, index) => value === b[index]);
}
/**
 * The shared change all covered issue bindings participate in, when every
 * binding names the same change and coordinating session.
 */
function sharedChangeOf(bindings) {
    const first = bindings[0];
    if (bindings.length <= 1 ||
        first?.change === undefined ||
        first.coordinator === undefined ||
        !bindings.every((binding) => binding.change === first.change && binding.coordinator === first.coordinator)) {
        return undefined;
    }
    return { change: first.change, coordinator: first.coordinator };
}
/** Whether a GitHub account is the configured app for this monitor identity. */
function isAppReview(review, identity) {
    if (review.account !== undefined) {
        return isAppAccount(review.account, {
            login: identity.appLogin,
            ...(identity.appAccountId === undefined ? {} : { id: identity.appAccountId }),
        }, { isBot: review.account.is_bot === true || review.account.type === 'Bot' });
    }
    return isAppLogin(review.login, identity.appLogin);
}
/**
 * The standing owner APPROVED review on the presented head. A saved review id
 * is matched against live history: a dismissed or missing saved review never
 * falls back to an older approval, and only a fresh review strictly later than
 * the revocation can authorize again. The submission time must be strictly
 * later than the presentation, and a changes-requested review supersedes it.
 */
export function acceptedMonitorApproval(input) {
    const presentation = input.presentation;
    const owner = input.ownerLogin.trim();
    const app = input.appLogin.trim();
    if (presentation === undefined || owner === '' || app === '' || owner === app)
        return undefined;
    if (!COMMIT.test(presentation.headSha))
        return undefined;
    const presentedAt = parseTime(presentation.presentedAt);
    if (presentedAt <= 0)
        return undefined;
    const isApp = (review) => isAppReview(review, {
        appLogin: app,
        ...(input.appAccountId === undefined ? {} : { appAccountId: input.appAccountId }),
    });
    const ownerReviews = input.reviews
        .map((review, index) => ({ review, index, at: parseTime(review.submittedAt) }))
        .filter(({ review, at }) => at > 0 && review.login === owner && !isApp(review));
    const authStates = new Set(['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']);
    const authOnHead = ownerReviews
        .filter(({ review }) => review.commitId === presentation.headSha && authStates.has(review.state))
        .sort((left, right) => left.at - right.at || left.index - right.index);
    const latestOnHead = authOnHead[authOnHead.length - 1];
    const changes = ownerReviews.filter(({ review }) => review.state === 'CHANGES_REQUESTED');
    let floor = 0;
    if (input.stored === undefined) {
        if (latestOnHead === undefined || latestOnHead.review.state !== 'APPROVED')
            return undefined;
        if (latestOnHead.at <= presentedAt)
            return undefined;
        if (changes.some(({ at }) => at >= latestOnHead.at))
            return undefined;
        return latestOnHead.review;
    }
    const stored = input.stored;
    if (stored.reviewerLogin !== undefined && stored.reviewerLogin !== owner)
        return undefined;
    floor = Math.max(floor, parseTime(stored.approvedAt));
    const storedEntry = ownerReviews.find(({ review }) => String(review.id) === String(stored.reviewId));
    if (storedEntry !== undefined)
        floor = Math.max(floor, storedEntry.at);
    for (const change of changes)
        floor = Math.max(floor, change.at);
    if (storedEntry !== undefined &&
        storedEntry.review.state === 'APPROVED' &&
        storedEntry.review.commitId === stored.commitSha &&
        storedEntry.review.commitId === presentation.headSha &&
        storedEntry.at > presentedAt &&
        !changes.some(({ at }) => at >= storedEntry.at)) {
        return storedEntry.review;
    }
    // The saved approval was revoked or became unavailable: only a fresh review
    // strictly later than the revocation may authorize again.
    if (latestOnHead === undefined || latestOnHead.review.state !== 'APPROVED')
        return undefined;
    if (latestOnHead.at <= Math.max(floor, presentedAt))
        return undefined;
    if (changes.some(({ at }) => at >= latestOnHead.at))
        return undefined;
    return latestOnHead.review;
}
/** The ignored-review lines for one entry: app, foreign, stale-head, pre-presentation. */
export function ignoredReviewLines(input) {
    const ignored = [];
    for (const review of input.reviews) {
        if (isAppReview(review, {
            appLogin: input.appLogin,
            ...(input.appAccountId === undefined ? {} : { appAccountId: input.appAccountId }),
        })) {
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
            if (parseTime(review.submittedAt) <= parseTime(input.presentation.presentedAt)) {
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
        if (review.login !== identity.ownerLogin || isAppReview(review, identity))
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
            continue;
        }
        if (review.state === 'APPROVED' && (review.body ?? '').trim() !== '') {
            consider(`review:${String(review.id)}`, review.login, parseTime(review.submittedAt), 'approval review comment', 'review', review.state, review.body);
        }
    }
    for (const comment of entry.comments) {
        if (comment.login !== identity.ownerLogin)
            continue;
        if (isAppReview(comment, identity))
            continue;
        const at = parseTime(comment.updatedAt ?? comment.createdAt);
        const id = comment.kind === 'review'
            ? `review-comment:${String(comment.id)}`
            : `comment:${String(comment.id)}`;
        const threadId = comment.kind === 'review' ? (comment.threadId ?? comment.inReplyTo ?? comment.id) : undefined;
        consider(id, comment.login, at, 'owner comment', 'comment', comment.updatedAt ?? comment.createdAt, comment.body);
        if (threadId !== undefined) {
            const last = remarks[remarks.length - 1];
            if (last !== undefined && last.id === id) {
                remarks[remarks.length - 1] = { ...last, threadId };
            }
        }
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
export function remarkReplyConfirmed(entry, remark, appLogin, appAccountId) {
    return replyForRemark(entry, remark, appLogin, appAccountId) !== undefined;
}
/** Whether this exact conflict pair already had its one escalation. */
function conflictEscalated(monitor, conflict) {
    const recorded = monitor?.conflictEscalation;
    if (recorded !== undefined) {
        return recorded.baseHead === conflict.baseHead && recorded.branchHead === conflict.branchHead;
    }
    // A legacy record may carry only the shared timestamp; check and stall notices never write it.
    return monitor?.escalatedAt !== undefined;
}
/**
 * Bind a legacy single-timestamp escalation to the conflict pair it belonged
 * to before a newer pair replaces it. Generic check/stall notices carry
 * checkNotificationAt and are never treated as conflict escalations.
 */
function bindLegacyConflictEscalation(record, conflict) {
    if (record === undefined ||
        conflict === undefined ||
        record.conflictEscalation !== undefined ||
        record.escalatedAt === undefined ||
        record.checkNotificationAt !== undefined) {
        return undefined;
    }
    return { ...record, escalatedAt: undefined, conflictEscalation: conflict };
}
/** Whether the local change branch carries a committed, merged, conflict-free resolution. */
async function conflictResolutionOf(git, workspace, conflict, signal) {
    const options = { cwd: workspace, ...(signal === undefined ? {} : { signal }) };
    const head = await git.run('git', ['rev-parse', 'HEAD'], options).catch(() => undefined);
    const localHead = head?.stdout.trim() ?? '';
    if (head === undefined || head.exitCode !== 0 || !COMMIT.test(localHead))
        return 'unverifiable';
    if (localHead === conflict.branchHead)
        return 'unresolved';
    for (const ancestor of [conflict.branchHead, conflict.baseHead]) {
        const contained = await git
            .run('git', ['merge-base', '--is-ancestor', ancestor, localHead], options)
            .catch(() => undefined);
        if (contained === undefined)
            return 'unverifiable';
        if (contained.exitCode === 1)
            return 'unresolved';
        if (contained.exitCode !== 0)
            return 'unverifiable';
    }
    const unmerged = await git.run('git', ['ls-files', '-u'], options).catch(() => undefined);
    if (unmerged === undefined || unmerged.exitCode !== 0)
        return 'unverifiable';
    if (unmerged.stdout.trim() !== '')
        return 'unresolved';
    return 'resolved';
}
/** The one app-authored reply that confirms a remark, in its own thread/context. */
function replyForRemark(entry, remark, appLogin, appAccountId) {
    const marker = replyMarker(remark);
    const identity = {
        appLogin,
        ...(appAccountId === undefined ? {} : { appAccountId }),
    };
    return entry.comments.find((comment) => {
        if (comment.login === '' || !isAppReview(comment, identity))
            return false;
        if (!(comment.body ?? '').includes(marker))
            return false;
        if (remark.threadId !== undefined) {
            return (comment.kind === 'review' &&
                comment.threadId !== undefined &&
                comment.threadId === remark.threadId);
        }
        return comment.kind !== 'review';
    });
}
/**
 * The original live H1 approval and its own presentation evidence that permit
 * converting a legacy H2 approval wait. The H1 presentation comment on GitHub
 * supplies the presentation moment and comment id; no H2 presentation evidence
 * is ever rewritten into an H1 presentation.
 */
export function legacyH1Evidence(entry, identity) {
    const archive = entry.monitor?.archive;
    if (archive === undefined || entry.monitor === undefined)
        return undefined;
    if (entry.pullRequest.headRefOid !== archive.h2)
        return undefined;
    if (entry.approval?.commitSha === archive.h1 && entry.presentation?.headSha === archive.h1) {
        return undefined;
    }
    if (entry.approval !== undefined && entry.approval.commitSha !== archive.h2)
        return undefined;
    const archivedAt = parseTime(archive.archivedAt);
    if (archivedAt <= 0)
        return undefined;
    const presentation = entry.comments.find((comment) => comment.kind !== 'review' &&
        comment.login !== '' &&
        isAppReview(comment, identity) &&
        (comment.body ?? '').includes(`presented head ${archive.h1} for the owner's review`));
    if (presentation === undefined)
        return undefined;
    const presentedAt = parseTime(presentation.createdAt);
    if (presentedAt <= 0)
        return undefined;
    const ownerReviews = entry.reviews
        .filter((review) => review.login === identity.ownerLogin &&
        !isAppReview(review, identity) &&
        review.commitId === archive.h1 &&
        parseTime(review.submittedAt) > presentedAt &&
        parseTime(review.submittedAt) <= archivedAt)
        .sort((left, right) => parseTime(left.submittedAt) - parseTime(right.submittedAt) ||
        String(left.id).localeCompare(String(right.id)));
    const latest = ownerReviews[ownerReviews.length - 1];
    if (latest === undefined || latest.state !== 'APPROVED')
        return undefined;
    const acceptedAt = parseTime(latest.submittedAt);
    const superseded = entry.reviews.some((review) => review.login === identity.ownerLogin &&
        !isAppReview(review, identity) &&
        review.state === 'CHANGES_REQUESTED' &&
        parseTime(review.submittedAt) >= acceptedAt);
    if (superseded)
        return undefined;
    return { review: latest, presentedAt: presentation.createdAt, commentId: presentation.id };
}
/** The original live H1 approval that permits converting a legacy H2 approval wait. */
export function legacyH1Approval(entry, identity) {
    return legacyH1Evidence(entry, identity)?.review;
}
/** Why the monitor must not automate this pull request, or undefined when it may. */
function foreignPullRequest(entry, input) {
    const app = input.identity.appLogin.trim();
    const pullRequest = entry.pullRequest;
    const authorAccount = pullRequest.authorAccount ?? { login: pullRequest.author };
    const expectedApp = {
        login: app,
        ...(input.identity.appAccountId === undefined ? {} : { id: input.identity.appAccountId }),
    };
    const authorBot = authorAccount.is_bot === true ||
        authorAccount.type === 'Bot' ||
        isAppLogin(pullRequest.author, app);
    const idConfirmed = input.identity.appAccountId === undefined
        ? true
        : authorAccount.id === undefined ||
            authorAccount.id === null ||
            String(authorAccount.id) === String(input.identity.appAccountId);
    const loginConfirmed = authorAccount.login === pullRequest.author || isAppLogin(pullRequest.author, app, authorBot);
    if (app === '' ||
        !idConfirmed ||
        !loginConfirmed ||
        !isAppAccount(authorAccount, expectedApp, { isBot: authorBot })) {
        return `pull request #${String(entry.pullRequest.number)} is not authored by the automation app; it is never automated`;
    }
    const [repositoryOwner = '', repositoryName = ''] = input.repository.split('/');
    const expectedRepository = input.repository.toLowerCase();
    const baseRepository = pullRequest.baseRepository?.trim().toLowerCase() ?? expectedRepository;
    const headRepository = pullRequest.headRepository?.trim().toLowerCase() ??
        `${pullRequest.headRepositoryOwner.toLowerCase()}/${repositoryName.toLowerCase()}`;
    if (repositoryOwner === '' ||
        repositoryName === '' ||
        pullRequest.headRepositoryOwner.toLowerCase() !== repositoryOwner.toLowerCase() ||
        baseRepository !== expectedRepository ||
        headRepository !== expectedRepository) {
        return `pull request #${String(entry.pullRequest.number)} does not belong to the repository pair of ${input.repository}; it is never automated`;
    }
    if (pullRequest.baseRefName !== 'main') {
        return `pull request #${String(entry.pullRequest.number)} targets "${pullRequest.baseRefName}", not the expected "main" branch; it is never automated`;
    }
    const kind = pullRequestKind(pullRequest.headRefName);
    const expectedBranch = kind === undefined
        ? undefined
        : kind.kind === 'proposal'
            ? `automation/change/${kind.change}`
            : kind.kind === 'implementation'
                ? `automation/impl/${kind.change}`
                : `automation/dependencies/${kind.change}`;
    if (kind === undefined || expectedBranch !== pullRequest.headRefName) {
        return `pull request #${String(entry.pullRequest.number)} has no confirmed change association; it is never automated`;
    }
    const archive = entry.monitor?.archive;
    if (archive !== undefined &&
        (archive.change !== kind.change || archive.pullRequest !== pullRequest.number)) {
        return `pull request #${String(entry.pullRequest.number)} archive record belongs to another change or pull request; it is never automated`;
    }
    return undefined;
}
/** Whether the shared integration status allows an integration review to start. */
function integrationReviewEligible(entry) {
    if (entry.integrationError !== undefined)
        return false;
    const status = entry.integrationStatus;
    if (status === undefined || integrationStatusContractError(status) !== undefined)
        return false;
    return status.readiness.ready === true && status.readiness.state === 'ready';
}
/** Whether the owner approval and receipt are current for this implementation head. */
function currentImplementationApproval(entry, identity, head) {
    if (entry.receipt !== 'match' || entry.presentation?.headSha !== head)
        return false;
    const approval = acceptedMonitorApproval({
        reviews: entry.reviews,
        presentation: entry.presentation,
        ownerLogin: identity.ownerLogin,
        appLogin: identity.appLogin,
        ...(identity.appAccountId === undefined ? {} : { appAccountId: identity.appAccountId }),
        ...(entry.approval === undefined ? {} : { stored: entry.approval }),
    });
    return (approval !== undefined &&
        entry.monitor?.processedReviews?.includes(approval.id) === true &&
        entry.approval?.commitSha === head);
}
function decideEntry(entry, input) {
    const kind = pullRequestKind(entry.pullRequest.headRefName);
    const head = entry.pullRequest.headRefOid;
    const ignored = ignoredReviewLines({
        reviews: entry.reviews,
        presentation: entry.presentation,
        ownerLogin: input.identity.ownerLogin,
        appLogin: input.identity.appLogin,
        ...(input.identity.appAccountId === undefined
            ? {}
            : { appAccountId: input.identity.appAccountId }),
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
    if (kind.kind === 'implementation' && entry.workspaceError !== undefined) {
        return {
            number: entry.pullRequest.number,
            kind: 'implementation',
            change: kind.change,
            head,
            action: 'wait',
            reasons: [entry.workspaceError],
            ignored,
        };
    }
    const remarks = outstandingRemarks(entry, input.identity);
    const archive = kind.kind === 'implementation' ? entry.monitor?.archive : undefined;
    const conflictObligation = kind.kind === 'implementation' && entry.integrationStatus?.state === 'review-required';
    const conflictAttempt = conflictObligation ? entry.integrationStatus?.conflictAt : undefined;
    const newBaseConflict = kind.kind === 'implementation' &&
        conflictObligation &&
        entry.pullRequest.mergeable === 'CONFLICTING' &&
        entry.localConflictResolution === 'resolved' &&
        entry.localBranchHead === head &&
        conflictAttempt !== undefined &&
        head !== conflictAttempt.branchHead &&
        typeof entry.pullRequest.baseRefOid === 'string' &&
        COMMIT.test(entry.pullRequest.baseRefOid) &&
        entry.pullRequest.baseRefOid !== conflictAttempt.baseHead;
    const conflictDetected = kind.kind === 'implementation' &&
        (conflictObligation || entry.pullRequest.mergeable === 'CONFLICTING');
    const remarksDeferred = conflictDetected && (entry.localConflictResolution !== 'resolved' || newBaseConflict);
    const base = {
        number: entry.pullRequest.number,
        kind: kind.kind,
        change: kind.change,
        head,
        ...(remarks.length === 0 ? {} : { remarks }),
        ...(remarksDeferred ? { remarksDeferred: true } : {}),
    };
    const green = monitorChecksGreen(entry.checks);
    const presentation = entry.presentation;
    const approval = acceptedMonitorApproval({
        reviews: entry.reviews,
        presentation,
        ownerLogin: input.identity.ownerLogin,
        appLogin: input.identity.appLogin,
        ...(input.identity.appAccountId === undefined
            ? {}
            : { appAccountId: input.identity.appAccountId }),
        ...(entry.approval === undefined ? {} : { stored: entry.approval }),
    });
    const archiveRemark = [...remarks]
        .filter((candidate) => archive !== undefined && candidate.at > parseTime(archive.archivedAt))
        .sort((left, right) => right.at - left.at)[0];
    const archivedCandidate = archive === undefined ? undefined : archive.h2;
    if (archive !== undefined &&
        (head !== archivedCandidate ||
            (entry.localBranchHead !== undefined && entry.localBranchHead !== archive.h2))) {
        return {
            ...base,
            action: 'unarchive',
            reasons: [
                'the local or published head is not the verified archive commit; restore the active change, repeat reviews, and present a fresh implementation',
            ],
            ignored,
        };
    }
    // An owner remark after the archive commit cancels the pending merge and
    // restores the change, even when a clean successor head was not presented
    // yet: the restore, the re-run reviews, and a new approval cycle come first.
    if (archive !== undefined && archiveRemark !== undefined) {
        return {
            ...base,
            action: 'unarchive',
            reasons: [`${archiveRemark.reason} after the archive commit cancels the pending merge`],
            ignored,
        };
    }
    // An interrupted archive cycle stays cancelled until restoration removes the
    // archive record; confirming the reply closes only the remark, never the merge ban.
    if (archive !== undefined && archive.interruptedAt !== undefined) {
        return {
            ...base,
            action: 'unarchive',
            reasons: [
                'the archive transition was interrupted; restore the change, repeat reviews, and obtain fresh approval before another archive cycle',
            ],
            ignored,
        };
    }
    // Any unconfirmed owner remark blocks the approval-dependent path; neither an
    // approval nor an archive commit is evidence that the app replied to it.
    if (archive !== undefined && remarks.length > 0) {
        return {
            ...base,
            action: 'unarchive',
            reasons: [
                'an unconfirmed owner remark blocks the archive merge; restore the change and reply before another archive cycle',
            ],
            ignored,
        };
    }
    if (conflictObligation) {
        if (archive !== undefined && entry.localConflictResolution === 'resolved') {
            return {
                ...base,
                action: 'unarchive',
                reasons: [
                    'the archived branch carries a completed local conflict resolution; restore the active change, keep the conflict obligation, and publish the resolution by an ordinary push',
                ],
                ignored,
            };
        }
        const status = entry.integrationStatus;
        if (status === undefined) {
            return {
                ...base,
                action: 'wait',
                remarksDeferred: true,
                reasons: [
                    entry.integrationError ??
                        'the shared integration readiness and merge state are unavailable; the conflict cannot be verified',
                ],
                ignored,
            };
        }
        const contractProblem = integrationStatusContractError(status);
        if (contractProblem !== undefined) {
            return {
                ...base,
                action: 'wait',
                remarksDeferred: true,
                reasons: [
                    `the shared integration readiness and merge state are incompatible (${contractProblem}); the conflict cannot be verified`,
                ],
                ignored,
            };
        }
        if (entry.localConflictResolution === 'resolved') {
            if (entry.localBranchHead !== head) {
                return {
                    ...base,
                    action: 'update',
                    reasons: [
                        'the recorded conflict has a confirmed completed local resolution that is not published yet; the ordinary update push publishes it and requires a fresh integration PASS',
                    ],
                    ignored,
                };
            }
            if (newBaseConflict) {
                return {
                    ...base,
                    action: 'update',
                    reasons: [
                        'the branch conflicts with its advanced base after an earlier resolution was published; the ordinary managed update merges the new base before checks or remarks',
                    ],
                    ignored,
                };
            }
        }
        else if (entry.localConflictResolution === 'unverifiable') {
            if (archive !== undefined) {
                return {
                    ...base,
                    action: 'unarchive',
                    reasons: [
                        'a recorded post-archive conflict obligation requires restoring the active change for a fresh integration review',
                    ],
                    ignored,
                };
            }
            return {
                ...base,
                action: 'wait',
                remarksDeferred: true,
                reasons: [
                    'the local conflict resolution of the change worktree cannot be verified; repair the worktree before publishing',
                ],
                ignored,
            };
        }
        else {
            const attempt = status.conflictAt;
            const attemptHead = attempt?.branchHead;
            if (attempt === undefined || attemptHead === undefined || !COMMIT.test(attemptHead)) {
                return {
                    ...base,
                    action: 'wait',
                    remarksDeferred: true,
                    reasons: [
                        'the persisted review-required conflict state names no readable attempted head; the conflict cannot be automated',
                    ],
                    ignored,
                };
            }
            if (!conflictEscalated(entry.monitor, attempt)) {
                return {
                    ...base,
                    action: 'escalate',
                    remarksDeferred: true,
                    escalation: { baseHead: attempt.baseHead, branchHead: attempt.branchHead },
                    reasons: [
                        'the base merge conflicts with the branch; the conflict obligation is recorded and the branch is unchanged, so the owner is escalated once to resolve it',
                    ],
                    ignored,
                };
            }
            if (archive !== undefined) {
                return {
                    ...base,
                    action: 'unarchive',
                    reasons: [
                        'a recorded post-archive conflict obligation requires restoring the active change for a fresh integration review',
                    ],
                    ignored,
                };
            }
            return {
                ...base,
                action: 'wait',
                remarksDeferred: true,
                reasons: [
                    'the recorded conflict obligation waits for a completed resolution on the branch',
                ],
                ignored,
            };
        }
    }
    if (entry.pullRequest.mergeable === 'CONFLICTING') {
        if (kind.kind === 'implementation') {
            const status = entry.integrationStatus;
            if (status === undefined) {
                return {
                    ...base,
                    action: 'wait',
                    remarksDeferred: true,
                    reasons: [
                        entry.integrationError ??
                            'the shared integration readiness and merge state are unavailable; the conflict cannot be verified',
                    ],
                    ignored,
                };
            }
            const contractProblem = integrationStatusContractError(status);
            if (contractProblem !== undefined) {
                return {
                    ...base,
                    action: 'wait',
                    remarksDeferred: true,
                    reasons: [
                        `the shared integration readiness and merge state are incompatible (${contractProblem}); the conflict cannot be verified`,
                    ],
                    ignored,
                };
            }
            if (status.state !== 'review-required') {
                return {
                    ...base,
                    action: 'update',
                    reasons: ['the branch conflicts with its base and is updated by a base merge'],
                    ignored,
                };
            }
        }
        else {
            return {
                ...base,
                action: 'update',
                reasons: ['the branch conflicts with its base and is updated by a base merge'],
                ignored,
            };
        }
    }
    if (archive === undefined && (presentation === undefined || presentation.headSha !== head)) {
        if (presentation !== undefined && kind.kind !== 'dependency' && !green) {
            return {
                ...base,
                action: 'wait',
                reasons: [
                    'the changed head has no green check set yet; revalidate before a new presentation',
                ],
                ignored,
            };
        }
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
    if (remarks.length > 0) {
        const latest = remarks[remarks.length - 1];
        return {
            ...base,
            action: 'update',
            reasons: [
                `${latest?.reason ?? 'owner remark'} has no confirmed app reply; outstanding feedback precedes the approval path`,
            ],
            ignored,
        };
    }
    // A red check never merges; a repeated failure escalates once.
    if (!green) {
        const failures = entry.monitor?.failures ?? 0;
        if (failures >= 2 &&
            entry.monitor?.checkNotificationAt === undefined &&
            entry.monitor?.escalatedAt === undefined) {
            return {
                ...base,
                action: 'escalate',
                notice: 'checks',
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
        if (archive.h2 === archive.h1) {
            return {
                ...base,
                action: 'wait',
                reasons: [
                    'the archive record names no distinct H1 -> H2 successor; the archive transition cannot be verified',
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
        // A verified archive-only successor keeps the H1 approval: it never asks
        // the owner for a second approval of H2.
        const direct = presentation?.headSha === archive.h1 &&
            entry.approval?.commitSha === archive.h1 &&
            approval !== undefined &&
            approval.commitId === archive.h1 &&
            (archive.reviewId === undefined || String(approval.id) === String(archive.reviewId))
            ? approval
            : undefined;
        const legacyEvidence = legacyH1Evidence(entry, input.identity);
        if (archive.verified !== true && direct === undefined && legacyEvidence === undefined) {
            return {
                ...base,
                action: 'wait',
                reasons: [
                    'the legacy archive record has no confirmed original H1 approval; the archive merge is blocked',
                ],
                ignored,
            };
        }
        const h1Approval = direct ?? legacyEvidence?.review;
        if (h1Approval === undefined) {
            return {
                ...base,
                action: 'unarchive',
                reasons: [
                    'the standing H1 approval is no longer valid; restore the active change and obtain fresh approval before another archive cycle',
                ],
                ignored,
            };
        }
        return {
            ...base,
            action: 'merge',
            reasons: [
                'the standing H1 approval authorizes merging the verified archive-only successor; its checks are green',
            ],
            ignored,
        };
    }
    if (approval === undefined) {
        const presentedAt = parseTime(presentation?.presentedAt ?? '');
        const stale = input.staleMs ?? STALE_MS;
        const idle = input.now - presentedAt;
        if (idle >= stale &&
            entry.monitor?.stallEscalatedAt === undefined &&
            entry.monitor?.escalatedAt === undefined) {
            return {
                ...base,
                action: 'escalate',
                notice: 'stall',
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
            reasons: [
                'the owner approved the implementation head; record it as the implementation approval',
            ],
            ignored,
        };
    }
    const status = entry.integrationStatus;
    if (entry.integrationError !== undefined) {
        return {
            ...base,
            action: 'wait',
            reasons: [
                `the shared integration evidence is incompatible or unavailable: ${entry.integrationError}`,
            ],
            ignored,
        };
    }
    if (status === undefined) {
        return {
            ...base,
            action: 'wait',
            reasons: [
                'the shared integration readiness service is unavailable; no integration review or archive can start',
            ],
            ignored,
        };
    }
    const contractProblem = integrationStatusContractError(status);
    if (contractProblem !== undefined) {
        return {
            ...base,
            action: 'wait',
            reasons: [
                `the shared integration readiness response is incompatible (${contractProblem}); no integration review or archive can start`,
            ],
            ignored,
        };
    }
    if (status.readiness.ready !== true || status.readiness.state !== 'ready') {
        return {
            ...base,
            action: 'wait',
            reasons: [
                `integration review is not yet eligible: ${status.readiness.detail}; ${status.readiness.remedy}`,
            ],
            ignored,
        };
    }
    if (!entry.integration || status.state === 'review-required') {
        // Recording H1 is not enough: the final branch must have its own current
        // integration-review PASS, and readiness is checked before any start.
        return {
            ...base,
            action: 'review',
            reasons: [
                status.state === 'review-required'
                    ? 'a recorded conflict resolution requires a fresh integration-review PASS on the final implementation branch'
                    : 'H1 is recorded; the change is ready for the integration-review start on the final implementation branch',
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
/** The one-line refusal for a configured tracker without an adapter. */
export function trackerBoundaryError(config) {
    return config.tracker === 'github'
        ? undefined
        : `Configure tracker "github" in .dsh/backlog.json; no adapter exists for "${config.tracker}"`;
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
/** Verify the H1 adoption receipt and the exact archive-only H1 -> H2 result. */
async function verifyArchiveSuccessor(input) {
    const { deps, root, change, h1, h2, signal } = input;
    if (!COMMIT.test(h1) || !COMMIT.test(h2) || h1 === h2) {
        return { ok: false, reason: `archive head ${h2} is not a distinct successor of h1 ${h1}` };
    }
    const receipts = deps.receipts();
    if (receipts === undefined) {
        return {
            ok: false,
            reason: 'the workflows automation receipt service is unavailable; H1 adoption evidence cannot be verified',
        };
    }
    let changeWorkspace;
    try {
        changeWorkspace = await resolveChangeWorkspace({
            root,
            change,
            git: deps.git,
            ...(signal === undefined ? {} : { signal }),
        });
    }
    catch (error) {
        return {
            ok: false,
            reason: `the dedicated change worktree of "${change}" could not be resolved for the H1 receipt check: ${error instanceof Error ? error.message : String(error)}`,
        };
    }
    let digest;
    try {
        const verified = await receipts.verify({
            workspace: changeWorkspace,
            change,
            commit: h1,
            ...(signal === undefined ? {} : { signal }),
        });
        if (!verified.ok)
            return { ok: false, reason: verified.reason };
        digest = verified.digest;
    }
    catch (error) {
        return {
            ok: false,
            reason: `the H1 adoption receipt could not be verified: ${error instanceof Error ? error.message : String(error)}`,
        };
    }
    if (!input.verifyDiff)
        return { ok: true, planDigest: digest };
    const proof = await verifyArchiveCommit({
        git: deps.git,
        workspace: changeWorkspace,
        h1,
        h2,
        change,
        ...(signal === undefined ? {} : { signal }),
    });
    if (!proof.ok)
        return proof;
    return { ok: true, planDigest: digest };
}
/** Verify the adopted plan and its signed receipt on the fetched target main. */
async function verifyAcceptedPlanOnTarget(input) {
    const { deps, root, change, signal } = input;
    const receipts = deps.receipts();
    if (receipts === undefined) {
        return {
            ok: false,
            reason: 'the workflows automation receipt service is unavailable; the adopted plan cannot be verified on the target',
        };
    }
    const options = { cwd: root, ...(signal === undefined ? {} : { signal }) };
    const fetched = await deps.git.run('git', ['fetch', '--quiet', 'origin', 'main'], {
        ...options,
        env: pushEnvironment(input.token),
    });
    if (fetched.exitCode !== 0) {
        return {
            ok: false,
            reason: `the target branch could not be fetched for plan confirmation: ${firstLine(fetched.stderr)}`,
        };
    }
    const target = await deps.git.run('git', ['rev-parse', 'refs/remotes/origin/main'], options);
    const targetSha = target.stdout.trim();
    if (target.exitCode !== 0 || !COMMIT.test(targetSha)) {
        return { ok: false, reason: 'the fetched target branch has no readable commit' };
    }
    const files = ['proposal.md', 'tasks.md'];
    for (const file of files) {
        const present = await deps.git.run('git', ['cat-file', '-e', `${targetSha}:openspec/changes/${change}/${file}`], options);
        if (present.exitCode !== 0) {
            return {
                ok: false,
                reason: `the merged plan of "${change}" is not confirmed on the fetched target ${targetSha.slice(0, 12)}`,
            };
        }
    }
    if (input.mergeSha !== undefined && COMMIT.test(input.mergeSha)) {
        const ancestor = await deps.git.run('git', ['merge-base', '--is-ancestor', input.mergeSha, targetSha], options);
        if (ancestor.exitCode !== 0) {
            return {
                ok: false,
                reason: `the confirmed merge ${input.mergeSha.slice(0, 12)} is not contained in the fetched target ${targetSha.slice(0, 12)}`,
            };
        }
    }
    try {
        const verified = await receipts.verify({
            workspace: root,
            change,
            commit: targetSha,
            ...(signal === undefined ? {} : { signal }),
        });
        if (!verified.ok) {
            return {
                ok: false,
                reason: `the signed receipt does not verify the adopted plan on the fetched target ${targetSha.slice(0, 12)}: ${verified.reason}`,
            };
        }
        return { ok: true, targetSha, planDigest: verified.digest };
    }
    catch (error) {
        return {
            ok: false,
            reason: `the target plan receipt could not be verified: ${error instanceof Error ? error.message : String(error)}`,
        };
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
            ...(typeof entry.node_id === 'string' ? { nodeId: entry.node_id } : {}),
            login: user.login,
            account: {
                login: user.login,
                ...(typeof user.id === 'number' || (typeof user.id === 'string' && user.id.trim() !== '')
                    ? { id: user.id }
                    : {}),
                ...(typeof user.type === 'string' ? { type: user.type } : {}),
                ...(typeof user.is_bot === 'boolean' ? { is_bot: user.is_bot } : {}),
            },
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
                account: {
                    login: user.login,
                    ...(typeof user.id === 'number' || (typeof user.id === 'string' && user.id.trim() !== '')
                        ? { id: user.id }
                        : {}),
                    ...(typeof user.type === 'string' ? { type: user.type } : {}),
                    ...(typeof user.is_bot === 'boolean' ? { is_bot: user.is_bot } : {}),
                },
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
async function listOpenPullRequests(deps, root, repository, token, signal) {
    const listed = await deps.gh.run('gh', [
        'pr',
        'list',
        '--state',
        'open',
        '--limit',
        '1000',
        '--json',
        'number,headRefName,headRefOid,baseRefName,baseRefOid,author,headRepositoryOwner,headRepository,isCrossRepository,mergeable,body',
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
        const authorRecord = isRecord(entry.author) ? entry.author : undefined;
        const author = authorRecord?.login;
        const headRepositoryOwner = isRecord(entry.headRepositoryOwner)
            ? entry.headRepositoryOwner.login
            : undefined;
        const headRepositoryOf = (value) => {
            if (typeof value === 'string' && value.trim() !== '')
                return value;
            if (isRecord(value) && typeof value.nameWithOwner === 'string')
                return value.nameWithOwner;
            return undefined;
        };
        const headRepository = headRepositoryOf(entry.headRepository);
        const baseRepository = headRepositoryOf(entry.baseRepository);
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
            ...(typeof entry.baseRefOid === 'string' ? { baseRefOid: entry.baseRefOid } : {}),
            author,
            authorAccount: githubAccountOf(authorRecord, author),
            headRepositoryOwner,
            ...(headRepository === undefined ? {} : { headRepository }),
            ...(baseRepository === undefined ? {} : { baseRepository }),
            mergeable: typeof entry.mergeable === 'string' ? entry.mergeable : null,
            ...(typeof entry.body === 'string' ? { body: entry.body } : {}),
        });
    }
    if (pullRequests.length >= 1000) {
        // More than the CLI's 1000-result ceiling: read every REST page instead of
        // deciding from a truncated list.
        const pages = await readAllPages({
            api: deps.api,
            token,
            path: `/repos/${repository}/pulls?state=open`,
            what: 'the open pull-request inventory',
            ...(signal === undefined ? {} : { signal }),
        });
        const repositoryOfEntry = (value) => isRecord(value) && typeof value.full_name === 'string' ? value.full_name : undefined;
        const complete = [];
        for (const entry of pages) {
            const user = isRecord(entry.user) ? entry.user : undefined;
            const base = isRecord(entry.base) ? entry.base : undefined;
            const head = isRecord(entry.head) ? entry.head : undefined;
            const baseRepo = base !== undefined ? repositoryOfEntry(base.repo) : undefined;
            const headRepo = head !== undefined ? repositoryOfEntry(head.repo) : undefined;
            const headOwner = headRepo?.split('/')[0];
            if (typeof entry.number !== 'number' ||
                typeof head?.ref !== 'string' ||
                typeof head?.sha !== 'string' ||
                typeof base?.ref !== 'string' ||
                user === undefined ||
                typeof user.login !== 'string' ||
                typeof headOwner !== 'string') {
                continue;
            }
            complete.push({
                number: entry.number,
                headRefName: head.ref,
                headRefOid: head.sha,
                baseRefName: base.ref,
                ...(typeof base?.sha === 'string' ? { baseRefOid: base.sha } : {}),
                author: user.login,
                authorAccount: githubAccountOf(user, user.login),
                headRepositoryOwner: headOwner,
                ...(headRepo === undefined ? {} : { headRepository: headRepo }),
                ...(baseRepo === undefined ? {} : { baseRepository: baseRepo }),
                mergeable: entry.mergeable_state === 'dirty'
                    ? 'CONFLICTING'
                    : entry.mergeable === true
                        ? 'MERGEABLE'
                        : null,
                ...(typeof entry.body === 'string' ? { body: entry.body } : {}),
            });
        }
        if (complete.length !== pages.length) {
            fail('the open pull-request inventory could not be mapped completely; nothing is decided');
        }
        return complete;
    }
    return pullRequests;
}
function githubAccountOf(record, login) {
    const id = record?.id;
    return {
        login,
        ...(typeof id === 'number' || (typeof id === 'string' && id.trim() !== '')
            ? { id: id }
            : {}),
        ...(typeof record?.type === 'string' ? { type: record.type } : {}),
        ...(typeof record?.is_bot === 'boolean' ? { is_bot: record.is_bot } : {}),
    };
}
/** The verified integration-pass acknowledgement, or the reason it cannot be trusted. */
async function integrationPassResult(deps, root, change) {
    const reviews = deps.reviews();
    if (reviews?.integrationPass === undefined) {
        return { ok: false, reason: 'the workflows integrationPass service is unavailable' };
    }
    let value;
    try {
        value = await reviews.integrationPass(root, change);
    }
    catch (error) {
        return {
            ok: false,
            reason: `the workflows integrationPass call failed: ${error instanceof Error ? error.message : String(error)}`,
        };
    }
    const problem = integrationPassContractError(value);
    if (problem !== undefined) {
        return {
            ok: false,
            reason: `the workflows integrationPass response is incompatible: ${problem}`,
        };
    }
    return { ok: true, value: value };
}
/** The change's current integration PASS, from the workflows review status service. */
async function integrationPass(deps, root, change) {
    const result = await integrationPassResult(deps, root, change);
    return result.ok && result.value === true;
}
async function readEntry(deps, root, repository, token, pullRequest, identity, signal) {
    const split = pullRequestKind(pullRequest.headRefName);
    const [reviews, comments, checks, presentation, approval, monitor] = await Promise.all([
        readReviews(deps.api, repository, token, pullRequest.number, signal),
        readComments(deps.api, repository, token, pullRequest.number, signal),
        readChecks(deps.api, repository, token, pullRequest.headRefOid, signal),
        readPresentation(root, pullRequest.number),
        readApproval(root, pullRequest.number),
        readMonitorRecord(root, pullRequest.number),
    ]);
    const foreign = foreignPullRequest({ pullRequest, ...(monitor === undefined ? {} : { monitor }) }, { identity, repository }) !== undefined;
    let receipt = 'missing';
    let integration = false;
    let integrationStatus;
    let integrationError;
    let localConflictResolution;
    let localBranchHead;
    let dependencyAssessment;
    let workspaceError;
    let changeWorkspace;
    if (!foreign && split?.kind === 'implementation') {
        try {
            changeWorkspace = await resolveChangeWorkspace({
                root,
                change: split.change,
                git: deps.git,
                ...(signal === undefined ? {} : { signal }),
            });
        }
        catch (error) {
            workspaceError = error instanceof Error ? error.message : String(error);
        }
    }
    if (!foreign && split !== undefined && split.kind !== 'dependency') {
        // A proposal's plan and receipt live in the automation checkout; an
        // implementation's plan, whole-spec PASS, and H1 adoption receipt live in
        // its dedicated change worktree.
        const receiptWorkspace = split.kind === 'implementation' ? changeWorkspace : root;
        if (receiptWorkspace !== undefined) {
            const receipts = deps.receipts();
            if (receipts !== undefined) {
                // The verified archive commit H2 inherits the H1 adoption evidence;
                // the archived tree no longer carries the active plan to sign.
                const archivedRecord = monitor?.archive;
                const archivedHead = split.kind === 'implementation' &&
                    archivedRecord !== undefined &&
                    pullRequest.headRefOid === archivedRecord.h2;
                const receiptCommit = archivedHead && archivedRecord !== undefined ? archivedRecord.h1 : pullRequest.headRefOid;
                const verified = await receipts.verify({
                    workspace: receiptWorkspace,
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
        }
        if (split.kind === 'implementation' && changeWorkspace !== undefined) {
            const pass = await integrationPassResult(deps, changeWorkspace, split.change);
            integration = pass.ok && pass.value === true;
            if (!pass.ok)
                integrationError = pass.reason;
            const reviewsService = deps.reviews();
            if (reviewsService?.integrationStatus !== undefined) {
                try {
                    const result = await reviewsService.integrationStatus(changeWorkspace, split.change);
                    const problem = integrationStatusContractError(result);
                    if (problem === undefined) {
                        integrationStatus = result;
                    }
                    else {
                        integrationError =
                            integrationError ??
                                `the workflows integrationStatus response is incompatible: ${problem}`;
                    }
                }
                catch (error) {
                    integrationError =
                        integrationError ??
                            `the workflows integrationStatus call failed: ${error instanceof Error ? error.message : String(error)}`;
                }
            }
            else {
                integrationError =
                    integrationError ?? 'the workflows integrationStatus service is unavailable';
            }
            if (monitor?.archive !== undefined ||
                (integrationStatus?.state === 'review-required' &&
                    integrationStatus.conflictAt !== undefined)) {
                const local = await deps.git
                    .run('git', ['rev-parse', 'HEAD'], {
                    cwd: changeWorkspace,
                    ...(signal === undefined ? {} : { signal }),
                })
                    .catch(() => undefined);
                const localHead = local?.stdout.trim() ?? '';
                if (local?.exitCode === 0 && COMMIT.test(localHead))
                    localBranchHead = localHead;
            }
            if (integrationStatus?.state === 'review-required' &&
                integrationStatus.conflictAt !== undefined) {
                localConflictResolution = await conflictResolutionOf(deps.git, changeWorkspace, integrationStatus.conflictAt, signal);
            }
        }
    }
    else if (!foreign && split?.kind === 'dependency') {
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
            ...(pullRequest.baseRefOid === undefined ? {} : { baseRefOid: pullRequest.baseRefOid }),
            author: pullRequest.author,
            authorAccount: pullRequest.authorAccount,
            headRepositoryOwner: pullRequest.headRepositoryOwner,
            ...(pullRequest.headRepository === undefined
                ? {}
                : { headRepository: pullRequest.headRepository }),
            ...(pullRequest.baseRepository === undefined
                ? {}
                : { baseRepository: pullRequest.baseRepository }),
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
        ...(localConflictResolution === undefined ? {} : { localConflictResolution }),
        ...(localBranchHead === undefined ? {} : { localBranchHead }),
        ...(integrationError === undefined ? {} : { integrationError }),
        ...(workspaceError === undefined ? {} : { workspaceError }),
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
    const pullRequests = await listOpenPullRequests(deps, root, repository, token, signal);
    const entries = [];
    for (const pullRequest of pullRequests) {
        entries.push(await readEntry(deps, root, repository, token, pullRequest, {
            ownerLogin: identity.ownerLogin,
            appLogin: identity.appLogin,
            ...(identity.appAccountId === undefined ? {} : { appAccountId: identity.appAccountId }),
        }, signal));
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
    const pullRequests = await listOpenPullRequests(deps, root, repository, token, signal);
    const pullRequest = pullRequests.find((entry) => entry.number === number);
    if (pullRequest === undefined)
        fail(`pull request #${String(number)} is not open`);
    const entry = await readEntry(deps, root, repository, token, pullRequest, {
        ownerLogin: identity.ownerLogin,
        appLogin: identity.appLogin,
        ...(identity.appAccountId === undefined ? {} : { appAccountId: identity.appAccountId }),
    }, signal);
    const decision = decideEntry(entry, {
        entries: [entry],
        identity: {
            ownerLogin: identity.ownerLogin,
            appLogin: identity.appLogin,
            ...(identity.appAccountId === undefined ? {} : { appAccountId: identity.appAccountId }),
        },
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
function extendedMonitorRecord(base, extra) {
    return { ...(base ?? {}), ...extra };
}
async function recordApplyCompleted(input) {
    const binding = await readIssueBinding(input.root, input.issue);
    if (binding === undefined)
        return;
    const at = new Date(input.now()).toISOString();
    const event = `pull-request:${String(input.pullRequest)}`;
    await updateIssueBinding(input.root, input.issue, (current) => {
        if (current.stageHistory.some((entry) => entry.stage === 'apply' &&
            entry.change === input.change &&
            entry.pullRequest === input.pullRequest &&
            entry.status === 'completed')) {
            return current;
        }
        return {
            ...current,
            ...(input.change === undefined ? {} : { change: input.change }),
            stage: 'apply',
            stageHistory: [
                ...current.stageHistory,
                {
                    stage: 'apply',
                    event,
                    status: 'completed',
                    at,
                    ...(input.change === undefined ? {} : { change: input.change }),
                    pullRequest: input.pullRequest,
                },
            ],
            updatedAt: at,
        };
    });
}
function approvalRecordOf(review, identity) {
    return {
        reviewId: review.id,
        ...(review.nodeId === undefined ? {} : { nodeId: review.nodeId }),
        commitSha: review.commitId,
        approvedAt: review.submittedAt,
        reviewerLogin: identity.ownerLogin,
    };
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
            const trackerProblem = trackerBoundaryError(config);
            if (trackerProblem !== undefined) {
                return { ok: false, action, reason: 'tracker', remedy: trackerProblem };
            }
            const signal = exec.signal;
            const agentSessionId = exec.agent?.session;
            const suppliedRunId = typeof args.runId === 'string' ? args.runId.trim() : '';
            const leaseRunId = suppliedRunId !== ''
                ? suppliedRunId
                : typeof agentSessionId?.id === 'string' && agentSessionId.id.trim() !== ''
                    ? agentSessionId.id
                    : randomUUID();
            const previousLease = await readLease(root, 'monitor', now);
            if (previousLease !== undefined && !previousLease.active) {
                await reconcileExpiration(root, {
                    clock: now,
                    confirm: (_fact, unfinished) => Promise.resolve(unfinished.length === 0),
                });
            }
            const lease = await acquireLease({
                root,
                job: 'monitor',
                runId: leaseRunId,
                ttlMs: 15 * 60_000,
                now,
            });
            if (!lease.acquired) {
                return {
                    ok: false,
                    action,
                    reason: 'lease',
                    remedy: lease.expired === true
                        ? `The expired monitor lease of run "${lease.lease.runId}" awaits reconciliation of its unfinished work; recover it before starting another run`
                        : `The monitor lease is held by run "${lease.lease.runId}"; wait for it to finish or expire`,
                };
            }
            const leaseHeld = async () => {
                const current = await readLease(root, 'monitor', now);
                return (current?.active === true &&
                    current.lease.runId === leaseRunId &&
                    current.lease.attempt === lease.lease.attempt);
            };
            const lostLease = async () => (await leaseHeld())
                ? undefined
                : {
                    ok: false,
                    reason: 'the monitor lease expired or was taken over; nothing was written',
                };
            try {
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
                        if (archive === undefined || entry.monitor === undefined)
                            continue;
                        const snapshotIdentity = {
                            ownerLogin: identity.ownerLogin,
                            appLogin: identity.appLogin,
                            ...(identity.appAccountId === undefined
                                ? {}
                                : { appAccountId: identity.appAccountId }),
                        };
                        const legacy = legacyH1Evidence(entry, snapshotIdentity);
                        if (legacy === undefined)
                            continue;
                        if (foreignPullRequest(entry, {
                            identity: snapshotIdentity,
                            repository,
                        }) !== undefined) {
                            continue;
                        }
                        const proof = await verifyArchiveSuccessor({
                            deps,
                            root,
                            change: archive.change,
                            h1: archive.h1,
                            h2: archive.h2,
                            ...(signal === undefined ? {} : { signal }),
                            verifyDiff: true,
                        });
                        if (!proof.ok)
                            continue;
                        await writeMonitorRecord(root, entry.pullRequest.number, extendedMonitorRecord(entry.monitor, {
                            archive: {
                                ...archive,
                                verified: true,
                                planDigest: proof.planDigest,
                            },
                        }));
                        legacyConversions.push({
                            pullRequest: entry.pullRequest.number,
                            verified: true,
                            h1: archive.h1,
                            h2: archive.h2,
                            h1ReviewId: legacy.review.id,
                            h2ReviewId: entry.approval?.reviewId,
                        });
                    }
                    // Count one distinct completed failed check-attempt per head; repeated
                    // polls of the same attempt and multiple jobs of one attempt are one.
                    for (const entry of entries) {
                        let state = entry.monitor ?? {};
                        if (foreignPullRequest(entry, {
                            identity: {
                                ownerLogin: identity.ownerLogin,
                                appLogin: identity.appLogin,
                                ...(identity.appAccountId === undefined
                                    ? {}
                                    : { appAccountId: identity.appAccountId }),
                            },
                            repository,
                        }) !== undefined) {
                            continue;
                        }
                        const legacyConflict = state.conflictEscalation === undefined &&
                            state.escalatedAt !== undefined &&
                            state.checkNotificationAt === undefined &&
                            entry.integrationStatus?.state === 'review-required'
                            ? entry.integrationStatus.conflictAt
                            : undefined;
                        const legacyMigration = bindLegacyConflictEscalation(state, legacyConflict);
                        if (legacyMigration !== undefined) {
                            state = legacyMigration;
                            await writeMonitorRecord(root, entry.pullRequest.number, state);
                        }
                        if (monitorChecksGreen(entry.checks)) {
                            const implementation = pullRequestKind(entry.pullRequest.headRefName)?.kind === 'implementation';
                            const keepLegacyEscalation = state.escalatedAt !== undefined &&
                                state.conflictEscalation === undefined &&
                                legacyConflict === undefined &&
                                implementation &&
                                entry.integrationStatus?.state !== 'ready';
                            if ((state.failures ?? 0) !== 0 ||
                                state.failureKey !== undefined ||
                                state.checkNotificationAt !== undefined ||
                                legacyConflict !== undefined) {
                                await writeMonitorRecord(root, entry.pullRequest.number, {
                                    ...state,
                                    failures: 0,
                                    failureKey: undefined,
                                    checkNotificationAt: undefined,
                                    ...(keepLegacyEscalation ? {} : { escalatedAt: undefined }),
                                    ...(legacyConflict === undefined ? {} : { conflictEscalation: legacyConflict }),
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
                            ...(refreshed.identity.appAccountId === undefined
                                ? {}
                                : { appAccountId: refreshed.identity.appAccountId }),
                        },
                        repository,
                        now: now(),
                    });
                    // Reconcile tracked pull requests that left the open list: confirm a
                    // merged transition (resuming partial label updates) or record closure
                    // without merging, then remember the reconciled state.
                    const trackedReconciled = [];
                    const openNumbers = new Set(refreshed.entries.map((entry) => entry.pullRequest.number));
                    const knownRecords = await listMonitorRecords(root);
                    const knownNumbers = new Set(knownRecords.map((candidate) => candidate.pullRequest));
                    for (const entry of refreshed.entries) {
                        if (knownNumbers.has(entry.pullRequest.number))
                            continue;
                        if (foreignPullRequest(entry, {
                            identity: {
                                ownerLogin: refreshed.identity.ownerLogin,
                                appLogin: refreshed.identity.appLogin,
                                ...(refreshed.identity.appAccountId === undefined
                                    ? {}
                                    : { appAccountId: refreshed.identity.appAccountId }),
                            },
                            repository,
                        }) !== undefined) {
                            continue;
                        }
                        const kind = pullRequestKind(entry.pullRequest.headRefName);
                        await writeMonitorRecord(root, entry.pullRequest.number, extendedMonitorRecord(undefined, {
                            coveredIssues: coveredIssuesOf(entry.pullRequest.body),
                            ...(kind === undefined ? {} : { change: kind.change, kind: kind.kind }),
                        }));
                        knownNumbers.add(entry.pullRequest.number);
                    }
                    let presentationNumbers = [];
                    try {
                        const names = await readdir(join(stateDirectory(root), 'presentations'));
                        presentationNumbers = names
                            .filter((name) => name.endsWith('.json'))
                            .map((name) => Number(name.slice(0, -5)))
                            .filter((value) => Number.isSafeInteger(value) && value > 0);
                    }
                    catch (error) {
                        if (error.code !== 'ENOENT')
                            throw error;
                    }
                    const allTracked = [
                        ...knownRecords,
                        ...presentationNumbers
                            .filter((pullRequest) => !knownNumbers.has(pullRequest))
                            .sort((left, right) => left - right)
                            .map((pullRequest) => ({ pullRequest, record: {} })),
                    ];
                    const applyIssueTransitions = async (pullRequest, kind, change, issues, completedBefore, recordBase) => {
                        const completed = [...completedBefore];
                        const transitions = [];
                        for (const issue of issues) {
                            if (completed.includes(issue)) {
                                transitions.push({ issue, action: 'already-completed' });
                                continue;
                            }
                            try {
                                const lost = await lostLease();
                                if (lost !== undefined)
                                    throw new Error(lost.reason);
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
                                completed.push(issue);
                                if (kind === 'implementation') {
                                    await recordApplyCompleted({ root, issue, change, pullRequest, now });
                                }
                                await writeMonitorRecord(root, pullRequest, extendedMonitorRecord(recordBase, {
                                    completedIssueTransitions: [...completed],
                                }));
                            }
                            catch (error) {
                                transitions.push({
                                    issue,
                                    error: error instanceof Error ? error.message : String(error),
                                });
                            }
                        }
                        return { transitions, completed };
                    };
                    for (const tracked of allTracked) {
                        if (openNumbers.has(tracked.pullRequest))
                            continue;
                        const record = tracked.record;
                        if (record.closedAt !== undefined) {
                            continue;
                        }
                        // A confirmed merge whose label transitions were interrupted resumes
                        // only the remaining transitions after re-verifying its evidence.
                        if (record.mergedAt !== undefined) {
                            const kind = record.kind === 'proposal' || record.kind === 'implementation'
                                ? record.kind
                                : record.archive !== undefined
                                    ? 'implementation'
                                    : undefined;
                            const covered = record.coveredIssues;
                            const already = record.completedIssueTransitions ?? [];
                            if (kind === undefined || covered === undefined) {
                                trackedReconciled.push({
                                    pullRequest: tracked.pullRequest,
                                    state: 'PENDING',
                                    reason: 'the confirmed merge lacks its saved issue composition or kind; transitions await reconciliation',
                                });
                                continue;
                            }
                            if (covered.every((issue) => already.includes(issue)))
                                continue;
                            const change = record.change ?? record.archive?.change;
                            if (change === undefined) {
                                trackedReconciled.push({
                                    pullRequest: tracked.pullRequest,
                                    state: 'PENDING',
                                    reason: 'the confirmed merge names no change; transitions await reconciliation',
                                });
                                continue;
                            }
                            if (kind === 'proposal') {
                                const proof = await verifyAcceptedPlanOnTarget({
                                    deps,
                                    root,
                                    token,
                                    change,
                                    ...(record.mergeSha === undefined ? {} : { mergeSha: record.mergeSha }),
                                    ...(signal === undefined ? {} : { signal }),
                                });
                                if (!proof.ok) {
                                    trackedReconciled.push({
                                        pullRequest: tracked.pullRequest,
                                        state: 'PENDING',
                                        reason: `the adopted plan is not verified on the target: ${proof.reason}`,
                                    });
                                    continue;
                                }
                            }
                            else if (record.archive !== undefined && record.archive.h2 !== record.archive.h1) {
                                const proof = await verifyArchiveSuccessor({
                                    deps,
                                    root,
                                    change: record.archive.change,
                                    h1: record.archive.h1,
                                    h2: record.archive.h2,
                                    ...(signal === undefined ? {} : { signal }),
                                    verifyDiff: true,
                                });
                                if (!proof.ok) {
                                    trackedReconciled.push({
                                        pullRequest: tracked.pullRequest,
                                        state: 'PENDING',
                                        reason: `the archive proof is not verified: ${proof.reason}`,
                                    });
                                    continue;
                                }
                            }
                            const applied = await applyIssueTransitions(tracked.pullRequest, kind, change, covered, already, record);
                            trackedReconciled.push({
                                pullRequest: tracked.pullRequest,
                                state: 'MERGED',
                                transitions: applied.transitions,
                            });
                            continue;
                        }
                        const viewed = await deps.gh.run('gh', [
                            'pr',
                            'view',
                            String(tracked.pullRequest),
                            '--json',
                            'state,mergedAt,headRefName,headRefOid,baseRefName,mergeCommit,body,author,headRepository,headRepositoryOwner',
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
                            const pending = (reason) => {
                                trackedReconciled.push({
                                    pullRequest: tracked.pullRequest,
                                    state: 'PENDING',
                                    reason,
                                });
                            };
                            const mergedAt = typeof live.mergedAt === 'string' ? live.mergedAt : '';
                            const head = typeof live.headRefName === 'string' ? live.headRefName : '';
                            const kindInfo = pullRequestKind(head);
                            const kind = kindInfo?.kind === 'proposal' || kindInfo?.kind === 'implementation'
                                ? kindInfo.kind
                                : undefined;
                            const change = kindInfo?.kind === 'proposal' || kindInfo?.kind === 'implementation'
                                ? kindInfo.change
                                : undefined;
                            const liveAuthor = isRecord(live.author)
                                ? githubAccountOf(live.author, typeof live.author.login === 'string' ? live.author.login : '')
                                : undefined;
                            const repoNameOf = (value) => isRecord(value) && typeof value.nameWithOwner === 'string'
                                ? value.nameWithOwner
                                : typeof value === 'string'
                                    ? value
                                    : undefined;
                            // gh pr view is scoped to the checkout repository: the CLI exposes
                            // headRepository but no baseRepository field, so the base is the
                            // configured repository itself; the head still has to match it.
                            const headRepo = repoNameOf(live.headRepository) ??
                                (isRecord(live.headRepositoryOwner) &&
                                    typeof live.headRepositoryOwner.login === 'string'
                                    ? `${live.headRepositoryOwner.login}/${repository.split('/')[1] ?? ''}`
                                    : undefined);
                            const baseRepo = repository;
                            const mergeCommit = isRecord(live.mergeCommit) ? live.mergeCommit : undefined;
                            const mergeSha = typeof mergeCommit?.oid === 'string' ? mergeCommit.oid : '';
                            const issues = coveredIssuesOf(typeof live.body === 'string' ? live.body : undefined);
                            const identityExpected = {
                                login: refreshed.identity.appLogin,
                                ...(refreshed.identity.appAccountId === undefined
                                    ? {}
                                    : { id: refreshed.identity.appAccountId }),
                            };
                            if (kind === undefined ||
                                change === undefined ||
                                liveAuthor === undefined ||
                                !isAppAccount(liveAuthor, identityExpected, {
                                    isBot: liveAuthor.is_bot === true || liveAuthor.type === 'Bot',
                                }) ||
                                (refreshed.identity.appAccountId !== undefined &&
                                    (liveAuthor.id === undefined ||
                                        String(liveAuthor.id) !== String(refreshed.identity.appAccountId))) ||
                                live.baseRefName !== 'main' ||
                                headRepo?.toLowerCase() !== repository.toLowerCase() ||
                                baseRepo?.toLowerCase() !== repository.toLowerCase() ||
                                typeof live.headRefOid !== 'string' ||
                                !COMMIT.test(live.headRefOid) ||
                                parseTime(mergedAt) <= 0 ||
                                !COMMIT.test(mergeSha)) {
                                pending('the merged pull request identity, branch pair, head, or merge commit is not confirmed; no status label was granted');
                                continue;
                            }
                            const savedCovered = record.coveredIssues;
                            if (savedCovered === undefined || !sameIssueSet(savedCovered, issues)) {
                                pending('the merged pull request body disagrees with the saved covered issue composition; no status label was granted');
                                continue;
                            }
                            if (kind === 'implementation') {
                                const candidate = record.archive?.h2;
                                if (record.archive === undefined ||
                                    record.archive.change !== change ||
                                    record.archive.pullRequest !== tracked.pullRequest ||
                                    candidate !== live.headRefOid) {
                                    pending('the merged implementation pull request does not match its recorded verified archive candidate; no status label was granted');
                                    continue;
                                }
                            }
                            if (kind === 'proposal') {
                                const proof = await verifyAcceptedPlanOnTarget({
                                    deps,
                                    root,
                                    token,
                                    change,
                                    mergeSha,
                                    ...(signal === undefined ? {} : { signal }),
                                });
                                if (!proof.ok) {
                                    pending(`the adopted plan is not verified on the fetched target: ${proof.reason}; readiness labels stay pending`);
                                    continue;
                                }
                            }
                            else if (record.archive !== undefined && record.archive.h2 !== record.archive.h1) {
                                const proof = await verifyArchiveSuccessor({
                                    deps,
                                    root,
                                    change,
                                    h1: record.archive.h1,
                                    h2: record.archive.h2,
                                    ...(signal === undefined ? {} : { signal }),
                                    verifyDiff: true,
                                });
                                if (!proof.ok) {
                                    pending(`the archive result is not verified: ${proof.reason}; completion labels stay pending`);
                                    continue;
                                }
                            }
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
                            const existingCompleted = record.completedIssueTransitions ?? [];
                            const mergedRecord = extendedMonitorRecord(record, {
                                mergedAt,
                                mergeSha,
                                coveredIssues: savedCovered,
                                change,
                                kind,
                                completedIssueTransitions: [...existingCompleted],
                            });
                            await writeMonitorRecord(root, tracked.pullRequest, mergedRecord);
                            const applied = await applyIssueTransitions(tracked.pullRequest, kind, change, savedCovered, existingCompleted, mergedRecord);
                            trackedReconciled.push({
                                pullRequest: tracked.pullRequest,
                                state: 'MERGED',
                                transitions: applied.transitions,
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
                    // Record the archive interruption before any remark is delivered, so a
                    // later confirm-reply can close only the remark and never restore merge authority.
                    for (const entry of refreshed.entries) {
                        const archive = entry.monitor?.archive;
                        if (archive === undefined || archive.interruptedAt !== undefined)
                            continue;
                        const decision = decisions.find((candidate) => candidate.number === entry.pullRequest.number);
                        if (decision?.action !== 'unarchive' || (decision.remarks ?? []).length === 0)
                            continue;
                        await writeMonitorRecord(root, entry.pullRequest.number, {
                            ...entry.monitor,
                            archive: {
                                ...archive,
                                interruptedAt: new Date(now()).toISOString(),
                                interruption: (decision.remarks ?? []).map((remark) => remark.reason).join('; '),
                            },
                        });
                    }
                    const remarkDeliveries = [];
                    const session = deps.sessions?.();
                    if (session !== undefined &&
                        decisions.some((decision) => (decision.remarks ?? []).length > 0)) {
                        const bindings = await listIssueBindings(root);
                        for (const entry of refreshed.entries) {
                            const decision = decisions.find((candidate) => candidate.number === entry.pullRequest.number);
                            const remarks = decision?.remarks ?? [];
                            if (decision?.remarksDeferred === true || remarks.length === 0)
                                continue;
                            const covered = coveredIssuesOf(entry.pullRequest.body);
                            const coveredBindings = covered
                                .map((issue) => bindings.find((candidate) => candidate.issue === issue && candidate.repository === repository))
                                .filter((binding) => binding !== undefined);
                            // Only a pull request bound to an issue routes to its original
                            // issue session. A standalone dependency pull request has no issue
                            // session; its answer uses the monitor's app reply-confirmation flow.
                            if (coveredBindings.length === 0)
                                continue;
                            const shared = sharedChangeOf(coveredBindings);
                            const targets = shared !== undefined
                                ? coveredBindings.filter((binding) => binding.sessionId === shared.coordinator)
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
                    const bindings = await listIssueBindings(root);
                    const eventsByIssue = new Map();
                    for (const [order, event] of issueEvents.entries()) {
                        if (event.event !== 'labeled' && event.event !== 'unlabeled')
                            continue;
                        const labelName = isRecord(event.label) && typeof event.label.name === 'string' ? event.label.name : '';
                        if (!requestLabels.has(labelName))
                            continue;
                        const issue = isRecord(event.issue) && typeof event.issue.number === 'number'
                            ? event.issue.number
                            : undefined;
                        if (issue === undefined || issue <= 0)
                            continue;
                        const at = typeof event.created_at === 'string' ? parseTime(event.created_at) : 0;
                        const list = eventsByIssue.get(issue) ?? [];
                        list.push({ event, at, order });
                        eventsByIssue.set(issue, list);
                    }
                    const stageRank = { explore: 1, propose: 2, apply: 3 };
                    for (const [issue, events] of [...eventsByIssue.entries()].sort((left, right) => left[0] - right[0])) {
                        const issueView = await deps.api.request({
                            method: 'GET',
                            path: `/repos/${repository}/issues/${String(issue)}`,
                            token,
                            ...(signal === undefined ? {} : { signal }),
                        });
                        const currentLabels = issueView.status === 200 &&
                            isRecord(issueView.data) &&
                            Array.isArray(issueView.data.labels)
                            ? new Set(issueView.data.labels.flatMap((label) => isRecord(label) && typeof label.name === 'string' ? [label.name] : []))
                            : undefined;
                        const issueBody = issueView.status === 200 &&
                            isRecord(issueView.data) &&
                            typeof issueView.data.body === 'string'
                            ? issueView.data.body
                            : undefined;
                        if (currentLabels === undefined) {
                            deliveries.push({
                                issue,
                                error: `the current labels of issue #${String(issue)} could not be read (HTTP ${String(issueView.status)}); no owner stage request was dispatched`,
                            });
                            continue;
                        }
                        // Replay the complete label history so a removed owner request, a
                        // later status label, or another account's re-label never grants a stage.
                        const latestByLabel = new Map();
                        for (const { event } of [...events].sort((left, right) => left.at - right.at || left.order - right.order)) {
                            if (event.event !== 'labeled' && event.event !== 'unlabeled')
                                continue;
                            const label = isRecord(event.label) && typeof event.label.name === 'string'
                                ? event.label.name
                                : '';
                            if (!requestLabels.has(label))
                                continue;
                            const actor = isRecord(event.actor) && typeof event.actor.login === 'string'
                                ? event.actor.login
                                : '';
                            const eventId = String(typeof event.id === 'number' || typeof event.id === 'string'
                                ? event.id
                                : `${label}:${typeof event.created_at === 'string' ? event.created_at : ''}`);
                            latestByLabel.set(label, {
                                active: event.event === 'labeled',
                                actor,
                                eventId,
                                label,
                            });
                        }
                        const binding = bindings.find((candidate) => candidate.issue === issue && candidate.repository === repository);
                        const activeStages = [];
                        for (const [label, stage] of requestLabels) {
                            const latest = latestByLabel.get(label);
                            if (latest === undefined ||
                                !latest.active ||
                                latest.actor !== refreshed.identity.ownerLogin ||
                                latest.actor === refreshed.identity.appLogin ||
                                !currentLabels.has(label)) {
                                continue;
                            }
                            const completed = binding?.stageHistory.some((entry) => entry.stage === stage &&
                                entry.event === latest.eventId &&
                                entry.status === 'completed');
                            if (completed === true)
                                continue;
                            activeStages.push({
                                issue,
                                stage,
                                eventId: latest.eventId,
                                label,
                                actor: latest.actor,
                            });
                        }
                        if (activeStages.length === 0)
                            continue;
                        activeStages.sort((left, right) => stageRank[right.stage] - stageRank[left.stage] ||
                            left.label.localeCompare(right.label));
                        const chosen = activeStages[0];
                        if (chosen === undefined)
                            continue;
                        issueRequests.push({ ...chosen });
                        const session = deps.sessions?.();
                        if (session === undefined) {
                            deliveries.push({
                                issue: chosen.issue,
                                stage: chosen.stage,
                                eventId: chosen.eventId,
                                error: 'The Host session controller service is unavailable; enable the Host session service and start a fresh session before dispatching the owner request',
                            });
                            continue;
                        }
                        try {
                            const schedule = deps.schedule?.();
                            if (schedule !== undefined) {
                                await ensureIssueTask({
                                    root,
                                    registryRoot: root,
                                    repository,
                                    issue: chosen.issue,
                                    schedule,
                                    ...(signal === undefined ? {} : { signal }),
                                    now,
                                });
                            }
                            {
                                const url = `https://github.com/${repository}/issues/${String(issue)}`;
                                const prompt = chosen.stage === 'explore'
                                    ? `The owner requested openspec-explore for issue ${url}. Request event: ${chosen.eventId}. Read the issue and its full discussion, follow the explore protocol, then publish the findings with backlog_issue(action: "complete-explore", issue: ${String(issue)}, event: "${chosen.eventId}", body: ...).`
                                    : `The owner requested openspec-${chosen.stage === 'apply' ? 'apply' : chosen.stage} for issue ${url}. Request event: ${chosen.eventId}. Read the issue and its full discussion and follow the ${chosen.stage} protocol.`;
                                const delivery = await deliverIssueWork({
                                    root,
                                    repository,
                                    issue,
                                    stage: chosen.stage,
                                    event: chosen.eventId,
                                    prompt,
                                    session,
                                    ...(issueBody === undefined ? {} : { issueBody }),
                                    ...(signal === undefined ? {} : { signal }),
                                    now,
                                });
                                const bound = await readIssueBinding(root, issue);
                                let marker;
                                if (bound?.sessionId !== undefined) {
                                    try {
                                        marker = {
                                            action: (await writeIssueSessionMarker({
                                                root,
                                                issue,
                                                sessionId: bound.sessionId,
                                                token,
                                                gh: deps.gh,
                                                ...(signal === undefined ? {} : { signal }),
                                                now: new Date(now()).toISOString(),
                                            })).action,
                                        };
                                    }
                                    catch (error) {
                                        marker = { error: error instanceof Error ? error.message : String(error) };
                                    }
                                }
                                deliveries.push({
                                    issue: chosen.issue,
                                    stage: chosen.stage,
                                    eventId: chosen.eventId,
                                    ...delivery,
                                    ...(marker === undefined ? {} : { marker }),
                                });
                            }
                            const binding = await readIssueBinding(root, issue);
                            if (binding !== undefined &&
                                !binding.stageHistory.some((entry) => entry.stage === chosen.stage && entry.event === chosen.eventId)) {
                                await recordIssueStage({
                                    root,
                                    issue,
                                    stage: chosen.stage,
                                    event: chosen.eventId,
                                    status: 'requested',
                                    ...(binding.change === undefined ? {} : { change: binding.change }),
                                    now,
                                });
                            }
                        }
                        catch (error) {
                            deliveries.push({
                                issue,
                                stage: chosen.stage,
                                eventId: chosen.eventId,
                                error: error instanceof Error ? error.message : String(error),
                            });
                        }
                    }
                    const releases = [];
                    try {
                        const reconciled = await statusRelease({
                            root,
                            git: deps.git,
                            gh: deps.gh,
                            token,
                            repository,
                            now: now(),
                            ...(signal === undefined ? {} : { signal }),
                        });
                        if (reconciled.found) {
                            const observed = reconciled.observation;
                            releases.push({
                                phase: reconciled.phase,
                                decision: reconciled.decision?.decision ?? 'none',
                                reason: reconciled.decision?.reason ?? reconciled.reason,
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
                                ...(reconciled.incident === undefined ? {} : { incident: reconciled.incident }),
                            });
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
                let records = live.entry.monitor;
                if (action === 'present') {
                    if (live.decision.action !== 'present')
                        return refusal('presented');
                    const head = live.entry.pullRequest.headRefOid;
                    const kind = pullRequestKind(live.entry.pullRequest.headRefName)?.kind;
                    if (kind === 'dependency') {
                        const lostBeforeBind = await lostLease();
                        if (lostBeforeBind !== undefined)
                            return lostBeforeBind;
                        const bound = await confirmDependencyHead(root, {
                            git: deps.git,
                            number,
                            branch: live.entry.pullRequest.headRefName,
                            head,
                            ownership: {
                                job: 'monitor',
                                runId: leaseRunId,
                                attempt: lease.lease.attempt,
                            },
                            now,
                        });
                        if (!bound.ok) {
                            return {
                                ok: false,
                                reason: `the refreshed dependency head ${head} could not be bound to its saved evidence (${bound.reason}); nothing was presented`,
                            };
                        }
                    }
                    await refreshToken();
                    const lostBeforePresent = await lostLease();
                    if (lostBeforePresent !== undefined)
                        return lostBeforePresent;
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
                    await writeMonitorRecord(root, number, extendedMonitorRecord(records, {
                        coveredIssues: coveredIssuesOf(live.entry.pullRequest.body),
                        ...(live.decision.change === undefined ? {} : { change: live.decision.change }),
                        kind: live.decision.kind,
                        failures: 0,
                        failureKey: undefined,
                        checkNotificationAt: undefined,
                        stallEscalatedAt: undefined,
                        escalatedAt: undefined,
                    }));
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
                        appAccountId: live.identity.appAccountId,
                        ...(live.entry.approval === undefined ? {} : { stored: live.entry.approval }),
                    });
                    if (accepted === undefined) {
                        return {
                            ok: false,
                            reason: 'no APPROVED review by the repository owner on the presented head after its presentation; nothing was recorded',
                        };
                    }
                    if (split.kind === 'dependency') {
                        const lostBeforeApprove = await lostLease();
                        if (lostBeforeApprove !== undefined)
                            return lostBeforeApprove;
                        await writeApproval(root, number, approvalRecordOf(accepted, live.identity));
                        await writeMonitorRecord(root, number, extendedMonitorRecord(records, {
                            processedReviews: [...new Set([...(records?.processedReviews ?? []), accepted.id])],
                            coveredIssues: coveredIssuesOf(pullRequest.body),
                            change: split.change,
                            kind: split.kind,
                        }));
                        return { ok: true, reviewId: accepted.id };
                    }
                    // The archive commit (H2) or the recorded head awaiting its merge is
                    // approved as the merge permission only: the receipt was checked before
                    // the archive and the plan no longer sits at the active change directory,
                    // so an archived head never re-signs a plan digest.
                    const archiveRecord = records?.archive;
                    if (archiveRecord !== undefined && pullRequest.headRefOid === archiveRecord.h2) {
                        const lostBeforeApprove = await lostLease();
                        if (lostBeforeApprove !== undefined)
                            return lostBeforeApprove;
                        await writeApproval(root, number, approvalRecordOf(accepted, live.identity));
                        await writeMonitorRecord(root, number, extendedMonitorRecord(records, {
                            processedReviews: [...new Set([...(records?.processedReviews ?? []), accepted.id])],
                            coveredIssues: coveredIssuesOf(pullRequest.body),
                            change: split.change,
                            kind: split.kind,
                        }));
                        return { ok: true, reviewId: accepted.id };
                    }
                    // The head may be a pull-request branch this checkout has not fetched.
                    const fetched = await deps.git.run('git', ['fetch', '--quiet', 'origin', pullRequest.headRefName], { cwd: root, env: pushEnvironment(token), ...(signal === undefined ? {} : { signal }) });
                    if (fetched.exitCode !== 0) {
                        fail(`the pull-request head could not be fetched: ${firstLine(fetched.stderr)}`);
                    }
                    // A current receipt for this head needs no second signing; a re-planned
                    // head signs the plan the owner just approved.
                    let receiptWorkspace;
                    if (split.kind === 'proposal') {
                        receiptWorkspace = root;
                    }
                    else {
                        try {
                            receiptWorkspace = await resolveChangeWorkspace({
                                root,
                                change: split.change,
                                git: deps.git,
                                ...(signal === undefined ? {} : { signal }),
                            });
                        }
                        catch (error) {
                            return {
                                ok: false,
                                reason: error instanceof Error ? error.message : String(error),
                            };
                        }
                    }
                    const verified = await requireReceipts(deps).verify({
                        workspace: receiptWorkspace,
                        change: split.change,
                        commit: pullRequest.headRefOid,
                        ...(signal === undefined ? {} : { signal }),
                    });
                    const issued = verified.ok
                        ? { ok: true, digest: verified.digest }
                        : await requireReceipts(deps).issue({
                            workspace: receiptWorkspace,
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
                    const lostBeforeApprove = await lostLease();
                    if (lostBeforeApprove !== undefined)
                        return lostBeforeApprove;
                    // The approval names the review's own commit, which the decision above
                    // proved is the current head; a later head is never covered by it.
                    await writeApproval(root, number, approvalRecordOf(accepted, live.identity));
                    await writeMonitorRecord(root, number, extendedMonitorRecord(records, {
                        processedReviews: [...new Set([...(records?.processedReviews ?? []), accepted.id])],
                        change: split.change,
                        kind: split.kind,
                        ...(split.kind === 'proposal'
                            ? { coveredIssues: coveredIssuesOf(pullRequest.body) }
                            : {}),
                    }));
                    return { ok: true, digest: issued.digest, reviewId: accepted.id };
                }
                if (action === 'escalate') {
                    if (live.decision.action !== 'escalate') {
                        if (records?.escalatedAt !== undefined ||
                            records?.checkNotificationAt !== undefined ||
                            records?.stallEscalatedAt !== undefined) {
                            return { escalated: false, reason: 'this pull request was already escalated once' };
                        }
                        return refusal('escalated');
                    }
                    await refreshToken();
                    const lostBeforeEscalate = await lostLease();
                    if (lostBeforeEscalate !== undefined)
                        return lostBeforeEscalate;
                    const response = await deps.api.request({
                        method: 'POST',
                        path: `/repos/${repository}/issues/${String(number)}/comments`,
                        token,
                        body: {
                            body: `The automation escalated pull request #${String(number)} once: ${live.decision.reasons.join('; ')}. The owner action is a review or a new instruction.`,
                        },
                        ...(signal === undefined ? {} : { signal }),
                    });
                    if (response.status !== 201) {
                        fail(`the escalation comment on #${String(number)} could not be posted (HTTP ${String(response.status)})`);
                    }
                    const at = new Date(now()).toISOString();
                    await writeMonitorRecord(root, number, {
                        ...records,
                        ...(live.decision.escalation === undefined
                            ? live.decision.notice === 'checks'
                                ? { checkNotificationAt: at }
                                : live.decision.notice === 'stall'
                                    ? { stallEscalatedAt: at }
                                    : { escalatedAt: at }
                            : { escalatedAt: at, conflictEscalation: live.decision.escalation }),
                    });
                    return { escalated: true };
                }
                const pullRequest = live.entry.pullRequest;
                if (action === 'confirm-reply') {
                    const deferred = live.decision.remarksDeferred === true;
                    const confirms = (remark) => remarkReplyConfirmed(live.entry, remark, live.identity.appLogin, live.identity.appAccountId);
                    const pending = (live.decision.remarks ?? []).filter((remark) => deferred || !confirms(remark));
                    const confirmed = deferred
                        ? []
                        : (live.decision.remarks ?? []).filter((remark) => confirms(remark));
                    if (confirmed.length > 0) {
                        const lostBeforeConfirm = await lostLease();
                        if (lostBeforeConfirm !== undefined)
                            return lostBeforeConfirm;
                        const coveredIssues = coveredIssuesOf(pullRequest.body);
                        const coveredBindings = [];
                        for (const issue of coveredIssues) {
                            const binding = await readIssueBinding(root, issue);
                            if (binding === undefined)
                                continue;
                            coveredBindings.push(binding);
                            const newReplies = confirmed.flatMap((remark) => {
                                const reply = replyForRemark(live.entry, remark, live.identity.appLogin, live.identity.appAccountId);
                                if (reply === undefined)
                                    return [];
                                const threadId = remark.threadId !== undefined
                                    ? String(remark.threadId)
                                    : String(reply.threadId ?? reply.inReplyTo ?? reply.id);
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
                        // The coordinator handled the remark once; the other participating
                        // sessions receive the confirmed outcome through their own delivery
                        // records, so a retry cannot prompt them twice.
                        const shared = sharedChangeOf(coveredBindings);
                        const outcomeSession = deps.sessions?.();
                        if (shared !== undefined && outcomeSession !== undefined) {
                            for (const remark of confirmed) {
                                const reply = replyForRemark(live.entry, remark, live.identity.appLogin, live.identity.appAccountId);
                                const outcome = (reply?.body ?? '').replace(replyMarker(remark), '').trim();
                                await deliverSharedDecision({
                                    root,
                                    repository,
                                    change: shared.change,
                                    stage: 'outcome',
                                    event: `${remark.id}@${remark.revision}`,
                                    session: outcomeSession,
                                    excludeSessionId: shared.coordinator,
                                    promptForIssue: (binding) => `Confirmed outcome of the owner remark on pull request #${String(number)} for shared change "${shared.change}" (issue #${String(binding.issue)}): ${outcome === '' ? 'the app reply is confirmed' : outcome}`,
                                    now,
                                    ...(signal === undefined ? {} : { signal }),
                                });
                            }
                        }
                        // Record the confirmation only after every outcome delivery settled,
                        // so a failed delivery is retried instead of being hidden as processed.
                        const lostBeforeRecord = await lostLease();
                        if (lostBeforeRecord !== undefined)
                            return lostBeforeRecord;
                        await writeMonitorRecord(root, number, {
                            ...records,
                            processedRemarks: {
                                ...(records?.processedRemarks ?? {}),
                                ...Object.fromEntries(confirmed.map((remark) => [remark.id, remark.revision])),
                            },
                        });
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
                    const mergeKind = live.decision.kind;
                    const mergeChange = live.decision.change;
                    const archiveRecord = records?.archive;
                    if (mergeKind === 'implementation') {
                        if (mergeChange === undefined) {
                            return {
                                ok: false,
                                reason: 'the implementation merge names no change; merge refused',
                            };
                        }
                        const archiveHead = archiveRecord?.h2;
                        if (archiveRecord === undefined ||
                            archiveRecord.change !== mergeChange ||
                            archiveRecord.pullRequest !== number ||
                            pullRequest.headRefOid !== archiveHead) {
                            return {
                                ok: false,
                                reason: 'the pull-request head is not the confirmed archive commit; merge refused',
                            };
                        }
                        if (archiveRecord.h2 === archiveRecord.h1) {
                            return {
                                ok: false,
                                reason: 'the archive record names no distinct H1 -> H2 successor; merge refused',
                            };
                        }
                        const proof = await verifyArchiveSuccessor({
                            deps,
                            root,
                            change: mergeChange,
                            h1: archiveRecord.h1,
                            h2: archiveRecord.h2,
                            ...(signal === undefined ? {} : { signal }),
                            verifyDiff: true,
                        });
                        if (!proof.ok) {
                            return {
                                ok: false,
                                reason: `the archive head is not the exact archive-only successor of H1 (${archiveRecord.h1} -> ${archiveRecord.h2}): ${proof.reason}; merge refused`,
                            };
                        }
                    }
                    const currentCovered = coveredIssuesOf(pullRequest.body);
                    const savedCovered = records?.coveredIssues;
                    if (savedCovered !== undefined && !sameIssueSet(savedCovered, currentCovered)) {
                        return {
                            ok: false,
                            reason: 'the pull-request description changed the covered issue set after approval; merge refused and issue transitions stay pending',
                        };
                    }
                    const mergeCovered = savedCovered ?? currentCovered;
                    await refreshToken();
                    let authorizedPair;
                    if (live.decision.kind === 'implementation') {
                        const change = live.decision.change;
                        if (change === undefined) {
                            return {
                                ok: false,
                                reason: 'the implementation merge names no change; merge refused',
                            };
                        }
                        const gate = deps.mergeGate?.();
                        if (gate === undefined ||
                            typeof gate.authorize !== 'function' ||
                            typeof gate.baseUpdate !== 'function') {
                            return {
                                ok: false,
                                reason: 'the workflows merge gate service is unavailable or incompatible; no merge was executed',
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
                        authorizedPair = {
                            head: livePr.headRefOid,
                            base: livePr.baseRefOid,
                        };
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
                        let authorized;
                        try {
                            authorized = await gate.authorize({
                                workspace: changeWorkspace,
                                change,
                                branch: livePr.headRefName,
                                base: `origin/${livePr.baseRefName}`,
                            });
                        }
                        catch (error) {
                            return {
                                ok: false,
                                reason: `the workflows merge gate authorization failed: ${error instanceof Error ? error.message : String(error)}; merge refused`,
                            };
                        }
                        if (!isRecord(authorized) || authorized['ok'] !== true) {
                            const denialReason = isRecord(authorized) && typeof authorized['reason'] === 'string'
                                ? authorized['reason']
                                : undefined;
                            return {
                                ok: false,
                                reason: isRecord(authorized) && authorized['ok'] === false
                                    ? (denialReason ?? 'the workflows merge gate denied the merge without a reason')
                                    : `the workflows merge gate returned an incompatible authorization response${denialReason === undefined ? '' : ` (${denialReason})`}; merge refused`,
                            };
                        }
                    }
                    // Re-read every authorization source immediately before the merge:
                    // fetch, local refs, and the merge-gate call all took time, and a
                    // dismissed H1 review, new remark, moved head, or edited description
                    // after the first read authorizes nothing.
                    await refreshToken();
                    const fresh = await readLive(deps, root, repository, token, number, now(), signal);
                    if (fresh.decision.action !== 'merge' ||
                        fresh.decision.kind !== mergeKind ||
                        fresh.entry.pullRequest.headRefOid !== pullRequest.headRefOid ||
                        fresh.entry.pullRequest.headRefName !== pullRequest.headRefName ||
                        (authorizedPair !== undefined &&
                            fresh.entry.pullRequest.baseRefOid !== undefined &&
                            fresh.entry.pullRequest.baseRefOid !== authorizedPair.base)) {
                        return {
                            ok: false,
                            reason: `the merge authorization changed before merge (${fresh.decision.action}: ${fresh.decision.reasons.join('; ')}); merge refused`,
                        };
                    }
                    if (mergeKind === 'implementation' &&
                        mergeChange !== undefined &&
                        archiveRecord !== undefined) {
                        const freshArchive = fresh.entry.monitor?.archive;
                        if (freshArchive === undefined ||
                            freshArchive.h1 !== archiveRecord.h1 ||
                            freshArchive.h2 !== archiveRecord.h2 ||
                            freshArchive.h2 !== fresh.entry.pullRequest.headRefOid) {
                            return {
                                ok: false,
                                reason: 'the archive relationship changed before merge; merge refused',
                            };
                        }
                        if (freshArchive.h2 === freshArchive.h1) {
                            return {
                                ok: false,
                                reason: 'the live archive record names no distinct H1 -> H2 successor; merge refused',
                            };
                        }
                        const freshProof = await verifyArchiveSuccessor({
                            deps,
                            root,
                            change: mergeChange,
                            h1: freshArchive.h1,
                            h2: freshArchive.h2,
                            ...(signal === undefined ? {} : { signal }),
                            verifyDiff: true,
                        });
                        if (!freshProof.ok) {
                            return {
                                ok: false,
                                reason: `the live archive proof no longer verifies before merge: ${freshProof.reason}; merge refused`,
                            };
                        }
                    }
                    if ((mergeKind === 'proposal' || mergeKind === 'implementation') &&
                        !sameIssueSet(coveredIssuesOf(fresh.entry.pullRequest.body), mergeCovered)) {
                        return {
                            ok: false,
                            reason: 'the pull-request description changed the covered issue set before merge; merge refused and issue transitions stay pending',
                        };
                    }
                    if (authorizedPair !== undefined) {
                        // Re-read both authoritative remote commit IDs immediately before
                        // the merge request: authorization holds only for the checked pair.
                        const finalView = await deps.gh.run('gh', [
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
                        const finalPr = finalView.exitCode === 0 ? parseJson(finalView.stdout, 'gh pr view') : undefined;
                        if (!isRecord(finalPr) ||
                            finalPr.state !== 'OPEN' ||
                            finalPr.headRefName !== pullRequest.headRefName ||
                            finalPr.baseRefName !== pullRequest.baseRefName ||
                            finalPr.headRefOid !== authorizedPair.head ||
                            finalPr.baseRefOid !== authorizedPair.base) {
                            return {
                                ok: false,
                                reason: 'the live pull-request source or base head moved after authorization; recheck the live pair and retry',
                            };
                        }
                    }
                    const lostBeforeMerge = await lostLease();
                    if (lostBeforeMerge !== undefined)
                        return lostBeforeMerge;
                    const merged = await deps.gh.run('gh', [
                        'pr',
                        'merge',
                        String(number),
                        '--merge',
                        '--match-head-commit',
                        pullRequest.headRefOid,
                    ], {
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
                    const viewed = await deps.gh.run('gh', [
                        'pr',
                        'view',
                        String(number),
                        '--json',
                        'state,mergedAt,headRefName,headRefOid,baseRefName,baseRefOid,mergeCommit,body,author,headRepository,headRepositoryOwner',
                    ], {
                        cwd: root,
                        env: appTokenEnv(token),
                        ...(signal === undefined ? {} : { signal }),
                    });
                    const confirmedMerge = viewed.exitCode === 0 ? parseJson(viewed.stdout, 'gh pr view') : undefined;
                    const confirmedAuthor = isRecord(confirmedMerge) && isRecord(confirmedMerge.author)
                        ? githubAccountOf(confirmedMerge.author, typeof confirmedMerge.author.login === 'string'
                            ? confirmedMerge.author.login
                            : '')
                        : undefined;
                    const mergeCommit = isRecord(confirmedMerge) && isRecord(confirmedMerge.mergeCommit)
                        ? confirmedMerge.mergeCommit
                        : undefined;
                    const mergeSha = typeof mergeCommit?.oid === 'string' ? mergeCommit.oid : '';
                    const confirmedBody = isRecord(confirmedMerge) && typeof confirmedMerge.body === 'string'
                        ? confirmedMerge.body
                        : undefined;
                    const confirmedAt = isRecord(confirmedMerge) && typeof confirmedMerge.mergedAt === 'string'
                        ? confirmedMerge.mergedAt
                        : '';
                    const identityExpected = {
                        login: live.identity.appLogin,
                        ...(live.identity.appAccountId === undefined ? {} : { id: live.identity.appAccountId }),
                    };
                    const repoNameOfConfirmed = (value) => isRecord(value) && typeof value.nameWithOwner === 'string'
                        ? value.nameWithOwner
                        : typeof value === 'string'
                            ? value
                            : undefined;
                    const headRepoValue = isRecord(confirmedMerge)
                        ? (repoNameOfConfirmed(confirmedMerge.headRepository) ??
                            (isRecord(confirmedMerge.headRepositoryOwner) &&
                                typeof confirmedMerge.headRepositoryOwner.login === 'string'
                                ? `${confirmedMerge.headRepositoryOwner.login}/${repository.split('/')[1] ?? ''}`
                                : undefined))
                        : undefined;
                    const baseRepoValue = repository;
                    const confirmedOk = isRecord(confirmedMerge) &&
                        confirmedMerge.state === 'MERGED' &&
                        parseTime(confirmedAt) > 0 &&
                        confirmedMerge.headRefName === pullRequest.headRefName &&
                        confirmedMerge.baseRefName === 'main' &&
                        confirmedMerge.headRefOid === pullRequest.headRefOid &&
                        COMMIT.test(mergeSha) &&
                        confirmedAuthor !== undefined &&
                        isAppAccount(confirmedAuthor, identityExpected, {
                            isBot: confirmedAuthor.is_bot === true || confirmedAuthor.type === 'Bot',
                        }) &&
                        (live.identity.appAccountId === undefined ||
                            (confirmedAuthor.id !== undefined &&
                                String(confirmedAuthor.id) === String(live.identity.appAccountId))) &&
                        typeof headRepoValue === 'string' &&
                        headRepoValue.toLowerCase() === repository.toLowerCase() &&
                        typeof baseRepoValue === 'string' &&
                        baseRepoValue.toLowerCase() === repository.toLowerCase() &&
                        confirmedBody !== undefined &&
                        (mergeKind === 'dependency' ||
                            sameIssueSet(coveredIssuesOf(confirmedBody), mergeCovered));
                    if (!confirmedOk) {
                        return {
                            ok: false,
                            reason: `the merge of pull request #${String(number)} is not confirmed with the expected head, repository identity, merged SHA, and saved issue set; issue transitions stay pending`,
                        };
                    }
                    const existingCompleted = records?.completedIssueTransitions ?? [];
                    const mergedRecordBase = extendedMonitorRecord(records, {
                        mergedAt: confirmedAt,
                        mergeConfirmedAt: confirmedAt,
                        mergeSha,
                        coveredIssues: mergeCovered,
                        ...(mergeChange === undefined ? {} : { change: mergeChange }),
                        kind: mergeKind,
                        completedIssueTransitions: [...existingCompleted],
                    });
                    if (mergeKind === 'proposal' && mergeChange !== undefined) {
                        const targetProof = await verifyAcceptedPlanOnTarget({
                            deps,
                            root,
                            token,
                            change: mergeChange,
                            mergeSha,
                            ...(signal === undefined ? {} : { signal }),
                        });
                        if (!targetProof.ok) {
                            await writeMonitorRecord(root, number, mergedRecordBase);
                            return {
                                ok: false,
                                merged: number,
                                reason: `the merged proposal plan of "${mergeChange}" is not confirmed on the fetched target (${targetProof.reason}); readiness labels stay pending`,
                            };
                        }
                    }
                    await writeMonitorRecord(root, number, mergedRecordBase);
                    const covered = mergeCovered;
                    const transitions = [];
                    const completed = [...existingCompleted];
                    for (const issue of covered) {
                        if (completed.includes(issue)) {
                            transitions.push({ issue, action: 'already-completed' });
                            continue;
                        }
                        try {
                            await refreshToken();
                            const transition = mergeKind === 'proposal'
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
                            completed.push(issue);
                            if (mergeKind === 'implementation') {
                                await recordApplyCompleted({
                                    root,
                                    issue,
                                    change: mergeChange,
                                    pullRequest: number,
                                    now,
                                });
                            }
                            await writeMonitorRecord(root, number, extendedMonitorRecord(records, {
                                mergedAt: confirmedAt,
                                mergeConfirmedAt: confirmedAt,
                                mergeSha,
                                coveredIssues: mergeCovered,
                                ...(mergeChange === undefined ? {} : { change: mergeChange }),
                                kind: mergeKind,
                                completedIssueTransitions: [...completed],
                            }));
                        }
                        catch (error) {
                            transitions.push({
                                issue,
                                error: error instanceof Error ? error.message : String(error),
                            });
                        }
                    }
                    return { ok: true, merged: number, transitions, completedIssueTransitions: completed };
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
                    if (live.decision.action !== 'update') {
                        const conflictUpdate = live.decision.kind === 'implementation' &&
                            live.entry.integrationStatus?.state === 'review-required' &&
                            live.entry.integrationStatus.conflictAt?.branchHead === pullRequest.headRefOid &&
                            (live.decision.action === 'escalate' || live.decision.action === 'wait');
                        if (!conflictUpdate)
                            return refusal('updated');
                    }
                    const change = live.decision.change;
                    if (change === undefined) {
                        return { ok: false, reason: 'the update does not identify one change' };
                    }
                    const implementation = live.decision.kind === 'implementation';
                    const dependency = live.decision.kind === 'dependency';
                    const gate = deps.mergeGate?.();
                    if (implementation &&
                        (gate === undefined ||
                            typeof gate.authorize !== 'function' ||
                            typeof gate.baseUpdate !== 'function')) {
                        return {
                            ok: false,
                            reason: 'the workflows merge gate service is unavailable or incompatible; no base update was attempted',
                        };
                    }
                    const runId = typeof args.runId === 'string' ? args.runId.trim() : '';
                    const lock = await readCheckoutLock(root);
                    if (runId === '' ||
                        lock === undefined ||
                        lock.runId !== runId ||
                        lock.job !== 'monitor' ||
                        lock.expiresAt <= now()) {
                        return {
                            ok: false,
                            reason: 'acquire the checkout lock with backlog_lock for this run before updating the branch; no live lock was found',
                        };
                    }
                    const ownership = await verifyCheckoutLock({
                        root,
                        runId,
                        job: 'monitor',
                        attempt: lock.attempt,
                        git: deps.git,
                        now,
                        ...(signal === undefined ? {} : { signal }),
                    });
                    if (!ownership.owned) {
                        return {
                            ok: false,
                            reason: `the monitor checkout lock was lost before the branch update (${ownership.reason}); reconcile the checkout and publication state`,
                        };
                    }
                    const branch = pullRequest.headRefName;
                    const workspace = implementation
                        ? await resolveChangeWorkspace({
                            root,
                            change,
                            git: deps.git,
                            ...(signal === undefined ? {} : { signal }),
                        })
                        : root;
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
                    const beforeUpdateOwnership = await verifyCheckoutLock({
                        root,
                        checkout: workspace,
                        runId,
                        job: 'monitor',
                        attempt: lock.attempt,
                        git: deps.git,
                        expectedBranch: branch,
                        ...(COMMIT.test(before) ? { expectedRevision: before } : {}),
                        now,
                        ...(signal === undefined ? {} : { signal }),
                    });
                    if (!beforeUpdateOwnership.owned) {
                        return {
                            ok: false,
                            reason: `the monitor checkout lock was lost before updating the branch (${beforeUpdateOwnership.reason}); reconcile the checkout and publication state`,
                        };
                    }
                    let head;
                    let noOp;
                    if (!implementation) {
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
                                        body: `The automation escalated pull request #${String(number)} once: the ${live.decision.kind} branch conflicts with its base and the merge was aborted without a force-push. The owner action is to resolve the conflict.`,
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
                                reason: `the ${live.decision.kind} base merge conflicts; the branch was aborted and is unchanged, so the owner is escalated once instead of force-pushed`,
                            };
                        }
                        head = (await deps.git.run('git', ['rev-parse', 'HEAD'], {
                            cwd: workspace,
                            ...(signal === undefined ? {} : { signal }),
                        })).stdout.trim();
                        noOp = !COMMIT.test(head) || head === before;
                    }
                    else {
                        if (gate === undefined) {
                            return {
                                ok: false,
                                reason: 'the workflows merge gate service is unavailable or incompatible; no base update was attempted',
                            };
                        }
                        if (live.entry.integrationStatus?.state === 'review-required') {
                            const migrated = bindLegacyConflictEscalation(records, live.entry.integrationStatus.conflictAt);
                            if (migrated !== undefined) {
                                await writeMonitorRecord(root, number, migrated);
                                records = migrated;
                            }
                        }
                        let updated;
                        try {
                            updated = await gate.baseUpdate({
                                workspace,
                                change,
                                branch,
                                base: `origin/${pullRequest.baseRefName}`,
                                ...(signal === undefined ? {} : { signal }),
                            });
                        }
                        catch (error) {
                            return {
                                ok: false,
                                reason: `the workflows merge gate base update failed: ${error instanceof Error ? error.message : String(error)}; no branch update was published`,
                            };
                        }
                        if (!isRecord(updated)) {
                            return {
                                ok: false,
                                reason: 'the workflows merge gate returned an incompatible base-update response; no branch update was published',
                            };
                        }
                        if (updated['ok'] === true) {
                            const candidateHead = updated['head'];
                            const transition = updated['transition'];
                            if (typeof candidateHead !== 'string' ||
                                !COMMIT.test(candidateHead) ||
                                (transition !== 'no-op' && transition !== 'updated') ||
                                (transition === 'no-op' && candidateHead !== before) ||
                                (transition === 'updated' && candidateHead === before)) {
                                return {
                                    ok: false,
                                    reason: 'the workflows merge gate returned an incompatible base-update result; no branch update was published',
                                };
                            }
                            head = candidateHead;
                            noOp = transition === 'no-op';
                        }
                        else if (updated['ok'] === false) {
                            const reason = typeof updated['reason'] === 'string' && updated['reason'].trim() !== ''
                                ? updated['reason']
                                : 'the workflows merge gate refused the base update without a reason';
                            const rawConflict = updated['conflict'];
                            let conflict;
                            if (rawConflict !== undefined) {
                                if (!isRecord(rawConflict) ||
                                    typeof rawConflict['baseHead'] !== 'string' ||
                                    typeof rawConflict['branchHead'] !== 'string' ||
                                    !COMMIT.test(rawConflict['baseHead']) ||
                                    !COMMIT.test(rawConflict['branchHead'])) {
                                    return {
                                        ok: false,
                                        conflict: true,
                                        reason: `${reason}; the merge gate returned an unreadable conflict obligation and the branch state must be reconciled`,
                                    };
                                }
                                conflict = {
                                    baseHead: rawConflict['baseHead'],
                                    branchHead: rawConflict['branchHead'],
                                };
                            }
                            if (conflict !== undefined &&
                                live.entry.integrationStatus?.state === 'ready' &&
                                records?.conflictEscalation === undefined &&
                                records?.escalatedAt !== undefined) {
                                // A conflict registered from a confirmed ready state cannot own an earlier generic notice timestamp.
                                await writeMonitorRecord(root, number, { ...records, escalatedAt: undefined });
                            }
                            return {
                                ok: false,
                                ...(conflict === undefined ? {} : { conflict: true, obligation: conflict }),
                                reason: conflict === undefined
                                    ? reason
                                    : `${reason}; the branch was aborted and is unchanged, so the persisted review-required obligation stays until it is resolved and a fresh integration-review PASS covers it`,
                            };
                        }
                        else {
                            return {
                                ok: false,
                                reason: 'the workflows merge gate returned an incompatible base-update response; no branch update was published',
                            };
                        }
                    }
                    const remark = latestRemark(live.entry, {
                        ownerLogin: live.identity.ownerLogin,
                        appLogin: live.identity.appLogin,
                    });
                    const hadConflictObligation = live.entry.integrationStatus?.state === 'review-required';
                    const localAhead = noOp && COMMIT.test(head) && head === before && head !== pullRequest.headRefOid;
                    if (localAhead) {
                        const descends = await deps.git.run('git', ['merge-base', '--is-ancestor', pullRequest.headRefOid, head], { cwd: workspace, ...(signal === undefined ? {} : { signal }) });
                        if (descends.exitCode !== 0) {
                            return {
                                ok: false,
                                head,
                                reason: 'the local branch does not descend from the live pull-request head; a force-push is refused',
                            };
                        }
                    }
                    // Only the verified coverage of the current commit and an outstanding
                    // conflict obligation require a new integration review; being ahead of
                    // the remote branch only decides whether this update has to push.
                    const covered = implementation ? await integrationPass(deps, workspace, change) : false;
                    const requestedHead = COMMIT.test(head) ? head : before;
                    // Conflict and remark obligations never bypass the current readiness prerequisites.
                    const integrationReady = integrationReviewEligible(live.entry);
                    const missingInitialReview = implementation &&
                        !covered &&
                        integrationReady &&
                        currentImplementationApproval(live.entry, live.identity, requestedHead);
                    const integrationReview = implementation &&
                        integrationReady &&
                        (remark !== undefined || hadConflictObligation || missingInitialReview)
                        ? { change, definition: 'integration-review' }
                        : undefined;
                    if (noOp && !localAhead) {
                        const revalidate = dependency
                            ? remark === undefined
                                ? undefined
                                : {
                                    checks: [
                                        'pnpm gen',
                                        'pnpm check',
                                        'pnpm gen:check',
                                        'pnpm validate:repo',
                                        'pnpm validate:composition',
                                        'pnpm validate:installer',
                                    ],
                                }
                            : integrationReview;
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
                            ...(revalidate === undefined ? {} : { revalidate }),
                        };
                    }
                    await refreshToken();
                    const beforePushOwnership = await verifyCheckoutLock({
                        root,
                        checkout: workspace,
                        runId,
                        job: 'monitor',
                        attempt: lock.attempt,
                        git: deps.git,
                        expectedBranch: branch,
                        expectedRevision: head,
                        now,
                        ...(signal === undefined ? {} : { signal }),
                    });
                    if (!beforePushOwnership.owned) {
                        return {
                            ok: false,
                            head,
                            reason: `the monitor checkout lock was lost before publication (${beforePushOwnership.reason}); the prepared branch was not pushed and awaits reconciliation`,
                        };
                    }
                    const lostBeforePush = await lostLease();
                    if (lostBeforePush !== undefined) {
                        return {
                            ...lostBeforePush,
                            head,
                            reason: `${lostBeforePush.reason}; the prepared branch was not pushed`,
                        };
                    }
                    const pushed = await deps.git.run('git', [
                        'push',
                        await appPushUrl({
                            root,
                            git: deps.git,
                            ...(signal === undefined ? {} : { signal }),
                        }),
                        `refs/heads/${branch}:refs/heads/${branch}`,
                    ], { cwd: workspace, env: pushEnvironment(token) });
                    if (pushed.exitCode !== 0) {
                        return {
                            ok: false,
                            reason: `the updated branch could not be pushed: ${firstLine(pushed.stderr)}`,
                        };
                    }
                    if (dependency) {
                        const lostBeforeBind = await lostLease();
                        if (lostBeforeBind !== undefined) {
                            return {
                                ...lostBeforeBind,
                                head,
                                reason: `${lostBeforeBind.reason}; the refreshed dependency head was not bound`,
                            };
                        }
                        const bound = await confirmDependencyHead(root, {
                            git: deps.git,
                            number,
                            branch,
                            head,
                            ownership: {
                                job: 'monitor',
                                runId: leaseRunId,
                                attempt: lease.lease.attempt,
                            },
                            now,
                        });
                        if (!bound.ok) {
                            return {
                                ok: false,
                                head,
                                reason: `the refreshed dependency head ${head} could not be bound to its saved evidence (${bound.reason}); run a fresh dependency check before merge`,
                            };
                        }
                    }
                    const revalidate = dependency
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
                        : integrationReview;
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
                        ...(revalidate === undefined ? {} : { revalidate }),
                    };
                }
                if (action === 'unarchive' || action === 'archive' || action === 'commit-archive') {
                    if (live.decision.kind === 'unknown' || live.decision.change === undefined) {
                        return { ok: false, reason: 'an unknown automation branch prefix never archives' };
                    }
                    const h1 = typeof args.h1 === 'string' ? args.h1 : '';
                    if (action === 'commit-archive') {
                        const preparation = await readArchivePreparation(root, number);
                        if (live.decision.kind !== 'implementation' ||
                            live.decision.action === 'unarchive' ||
                            !COMMIT.test(h1) ||
                            preparation === undefined ||
                            preparation.change !== live.decision.change ||
                            preparation.pullRequest !== number ||
                            preparation.h1 !== h1) {
                            return refusal('archived');
                        }
                    }
                    else if (live.decision.action !== (action === 'unarchive' ? 'unarchive' : 'archive')) {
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
                    const lostBeforeArchive = await lostLease();
                    if (lostBeforeArchive !== undefined)
                        return lostBeforeArchive;
                    if (action === 'unarchive') {
                        if (records?.archive !== undefined && records.archive.interruptedAt === undefined) {
                            await writeMonitorRecord(root, number, {
                                ...records,
                                archive: {
                                    ...records.archive,
                                    interruptedAt: new Date(now()).toISOString(),
                                    interruption: 'archive interrupted by owner feedback',
                                },
                            });
                        }
                        return unarchiveChange(io);
                    }
                    if (action === 'commit-archive')
                        return commitArchive({ ...io, h1 });
                    if (!COMMIT.test(h1)) {
                        return { ok: false, reason: 'archive needs the owner-approved h1 commit' };
                    }
                    return prepareArchive(io);
                }
                throw new Error('backlog monitor: action must be scan, present, approve, review, archive, commit-archive, merge, update, unarchive, or escalate');
            }
            finally {
                await releaseLease(root, 'monitor', leaseRunId, lease.lease.attempt, now);
            }
        },
    };
}
