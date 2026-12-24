import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { commandInvocation, RELEASE_TIMEOUT_MS, withTimeout, } from './command.js';
import { appTokenEnv } from './github.js';
import { planReleaseWindow } from './release.js';
import { releaseCommitMessage, stageAndCommitRelease, } from './release-commit.js';
import { releaseEvidence, renderReleaseNotes, validateReleaseNotes } from './release-notes.js';
import { initialReleaseState, occurrenceOf, releaseRunIdProblem, updateReleaseState, writeReleaseReport, } from './release-state.js';
import { statusRelease } from './release-status.js';
import { parseStatus, prepareReleaseTree, RELEASE_CLEANUP_TIMEOUT_MS, releaseContentDigest, } from './release-tree.js';
import { acquireCheckoutLock, holdCheckoutLock, releaseCheckoutLock, verifyCheckoutLock, } from './state.js';
/**
 * The complete local release gate and isolated preparation.
 *
 * Preparation runs only in the dedicated automation checkout under the
 * existing checkout lock: it defers on an active review, starts from the pinned
 * remote head, validates the notes against the planned evidence, prepares the
 * tree, runs the complete local gate and issue-close preview, and creates one
 * guarded release commit whose exact tree is persisted for publication.
 */
/** The exact local gate sequence of design D6 after `release:prepare`. */
export const RELEASE_GATE_STEPS = [
    'pnpm build',
    'pnpm validate',
    'pnpm reviews:check --all',
    'pnpm validate:composition',
    'pnpm validate:installer',
    'pnpm dogfood',
    'pnpm gen:check',
    'pnpm issues:close',
];
/** The pnpm argument list of each gate step; `issues:close` asks for JSON. */
export const RELEASE_GATE_COMMANDS = [
    { name: 'pnpm build', args: ['run', 'build'] },
    { name: 'pnpm validate', args: ['run', 'validate'] },
    { name: 'pnpm reviews:check --all', args: ['run', 'reviews:check', '--', '--all'] },
    { name: 'pnpm validate:composition', args: ['run', 'validate:composition'] },
    { name: 'pnpm validate:installer', args: ['run', 'validate:installer'] },
    { name: 'pnpm dogfood', args: ['run', 'dogfood'] },
    { name: 'pnpm gen:check', args: ['run', 'gen:check'] },
    { name: 'pnpm issues:close', args: ['--silent', 'run', 'issues:close', '--json'] },
];
function firstLine(text) {
    return text.trim().split('\n')[0]?.trim() ?? '';
}
function fail(message) {
    throw new Error(`backlog release: ${message}`);
}
/** Run every local release gate step in order against the prepared tree. */
export async function runReleaseGate(input) {
    const stages = [];
    const runner = withTimeout(input.runner, RELEASE_TIMEOUT_MS);
    for (const step of RELEASE_GATE_COMMANDS) {
        const args = step.name === 'pnpm issues:close' && input.baselineTag !== undefined
            ? [...step.args, '--from', input.baselineTag]
            : step.args;
        const invocation = commandInvocation('pnpm', args);
        const result = await runner.run(invocation.command, invocation.args, {
            cwd: input.root,
            ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        const detail = result.timedOut === true
            ? 'timed out at the command time bound'
            : result.stderr.trim() === '' && result.stdout.trim() === ''
                ? undefined
                : firstLine(result.stderr || result.stdout).slice(0, 300);
        const stage = {
            name: step.name,
            ok: result.exitCode === 0,
            exitCode: result.exitCode,
            ...(detail === undefined ? {} : { detail }),
        };
        stages.push(stage);
        if (!stage.ok) {
            return {
                ok: false,
                failedStage: step.name,
                stages,
                reason: `${step.name} failed with exit code ${String(result.exitCode)}${stage.detail === undefined ? '' : `: ${stage.detail}`}`,
            };
        }
        if (step.name === 'pnpm issues:close') {
            const preview = parseCloseout(result.stdout, input.expectedIssues === undefined
                ? undefined
                : [...input.expectedIssues, ...(input.excludedIssues ?? [])]);
            if (!preview.ok) {
                return {
                    ok: false,
                    failedStage: 'closeout',
                    stages,
                    closeout: preview,
                    reason: preview.reason,
                };
            }
            return { ok: true, stages, closeout: preview };
        }
    }
    return { ok: false, stages, reason: 'the release gate ran no steps' };
}
function parseCloseout(stdout, expected) {
    let parsed;
    try {
        parsed = JSON.parse(stdout);
    }
    catch {
        return { ok: false, issues: [], reason: 'the issue-close dry run returned unreadable JSON' };
    }
    if (!Array.isArray(parsed)) {
        return { ok: false, issues: [], reason: 'the issue-close dry run returned no issue list' };
    }
    const issues = [];
    for (const entry of parsed) {
        const issue = typeof entry === 'object' && entry !== null && !Array.isArray(entry)
            ? entry.issue
            : undefined;
        if (typeof issue !== 'number' || !Number.isSafeInteger(issue) || issue <= 0) {
            return {
                ok: false,
                issues: [],
                reason: 'the issue-close dry run carries an unreadable issue entry',
            };
        }
        if (!issues.includes(issue))
            issues.push(issue);
    }
    issues.sort((left, right) => left - right);
    if (expected === undefined)
        return { ok: true, issues };
    const wanted = [...new Set(expected)].sort((left, right) => left - right);
    const same = issues.length === wanted.length && issues.every((issue, index) => issue === wanted[index]);
    if (!same) {
        return {
            ok: false,
            issues,
            reason: `the issue-close dry run plans [${issues.join(', ')}] while the release plan expects [${wanted.join(', ')}]`,
        };
    }
    return { ok: true, issues };
}
async function repositoryFromGh(input) {
    if (input.gh === undefined)
        return undefined;
    const viewed = await input.gh.run('gh', ['repo', 'view', '--json', 'nameWithOwner'], {
        cwd: input.root,
        ...(input.token === undefined ? {} : { env: appTokenEnv(input.token) }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if (viewed.exitCode !== 0)
        return undefined;
    try {
        const parsed = JSON.parse(viewed.stdout);
        if (typeof parsed === 'object' &&
            parsed !== null &&
            !Array.isArray(parsed) &&
            typeof parsed.nameWithOwner === 'string') {
            return parsed.nameWithOwner;
        }
    }
    catch {
        return undefined;
    }
    return undefined;
}
export function releaseJobEnabled(config, jobId) {
    return config.jobs.some((job) => job.kind === 'release' && job.enabled && (jobId === undefined || job.id === jobId));
}
function activePhase(phase) {
    return (phase === 'planned' ||
        phase === 'prepared' ||
        phase === 'push_pending' ||
        phase === 'ci_pending' ||
        phase === 'published' ||
        phase === 'closing_issues');
}
function buildState(previous, input) {
    const initial = initialReleaseState({
        repository: input.repository,
        occurrence: input.occurrence,
        runId: input.runId,
        ...(input.baseline === undefined ? {} : { baseline: input.baseline }),
        head: input.head,
        version: input.version,
        expectedIssues: input.expectedIssues,
        phase: input.phase,
        now: input.now,
        ...(input.lastErrorStage === undefined ? {} : { lastErrorStage: input.lastErrorStage }),
        ...(input.lastError === undefined ? {} : { lastError: input.lastError }),
    });
    const sameAttempt = previous !== undefined &&
        activePhase(previous.phase) &&
        previous.occurrence === input.occurrence &&
        previous.head === input.head &&
        previous.version === input.version &&
        previous.baseline?.tag === input.baseline?.tag;
    if (!sameAttempt) {
        return {
            ...initial,
            ...(input.preparedCommit === undefined ? {} : { preparedCommit: input.preparedCommit }),
            ...(input.preparedTree === undefined ? {} : { preparedTree: input.preparedTree }),
        };
    }
    const at = new Date(input.now).toISOString();
    const phaseChangedAt = previous.phase === input.phase ? previous.timestamps.phaseChangedAt : at;
    const baseline = input.baseline === undefined ? previous.baseline : input.baseline;
    const preparedCommit = input.preparedCommit === undefined ? previous.preparedCommit : input.preparedCommit;
    const preparedTree = input.preparedTree === undefined ? previous.preparedTree : input.preparedTree;
    return {
        schemaVersion: 1,
        repository: input.repository === '' ? previous.repository : input.repository,
        occurrence: input.occurrence,
        runId: input.runId,
        ...(baseline === undefined ? {} : { baseline }),
        head: input.head,
        version: input.version,
        expectedIssues: initial.expectedIssues,
        ...(preparedCommit === undefined ? {} : { preparedCommit }),
        ...(preparedTree === undefined ? {} : { preparedTree }),
        phase: input.phase,
        ...(previous.workflowRun === undefined ? {} : { workflowRun: previous.workflowRun }),
        ...(previous.escalation === undefined ? {} : { escalation: previous.escalation }),
        timestamps: {
            ...previous.timestamps,
            updatedAt: at,
            phaseChangedAt,
        },
        ...(input.lastErrorStage === undefined ? {} : { lastErrorStage: input.lastErrorStage }),
        ...(input.lastError === undefined ? {} : { lastError: input.lastError }),
    };
}
async function cleanupPreparedTree(input) {
    // Cleanup runs after a cancelled command and must finish under its own bounded Git calls.
    const options = { cwd: input.root, timeoutMs: RELEASE_CLEANUP_TIMEOUT_MS };
    if (Object.keys(input.owned).length === 0)
        return true;
    const status = await input.git
        .run('git', ['status', '--porcelain', '-z'], options)
        .catch(() => undefined);
    if (status === undefined || status.exitCode !== 0)
        return false;
    let clean = true;
    for (const entry of parseStatus(status.stdout)) {
        const expected = input.owned[entry.path];
        if (expected === undefined)
            continue;
        const file = join(input.root, ...entry.path.split('/'));
        const index = await input.git
            .run('git', ['show', `:${entry.path}`], options)
            .catch(() => undefined);
        const indexPresent = index !== undefined && index.exitCode === 0;
        const indexOwned = indexPresent && releaseContentDigest(index.stdout) === expected;
        if (indexOwned) {
            const unstaged = await input.git
                .run('git', ['restore', `--source=${input.head}`, '--staged', '--', entry.path], options)
                .catch(() => undefined);
            if (unstaged === undefined || unstaged.exitCode !== 0)
                clean = false;
        }
        const worktree = await readFile(file).catch(() => undefined);
        if (worktree === undefined || releaseContentDigest(worktree) !== expected)
            continue;
        if (entry.status === '??') {
            if (!indexPresent || indexOwned) {
                try {
                    await rm(file, { force: true });
                }
                catch {
                    clean = false;
                }
            }
            continue;
        }
        const restored = await input.git
            .run('git', ['restore', `--source=${input.head}`, '--worktree', '--', entry.path], options)
            .catch(() => undefined);
        if (restored !== undefined && restored.exitCode === 0)
            continue;
        const inHead = await input.git
            .run('git', ['cat-file', '-e', `${input.head}:${entry.path}`], options)
            .catch(() => undefined);
        if (inHead !== undefined && inHead.exitCode !== 0) {
            const current = await readFile(file).catch(() => undefined);
            if (current !== undefined && releaseContentDigest(current) === expected) {
                try {
                    await rm(file, { force: true });
                }
                catch {
                    clean = false;
                }
            }
            continue;
        }
        clean = false;
    }
    return clean;
}
async function reconcileFailedCommit(input) {
    const options = { cwd: input.root, timeoutMs: RELEASE_CLEANUP_TIMEOUT_MS };
    const readHead = async () => {
        const parsed = await input.git.run('git', ['rev-parse', 'HEAD'], options).catch(() => undefined);
        if (parsed !== undefined && parsed.exitCode === 0 && parsed.stdout.trim() !== '') {
            return parsed.stdout.trim();
        }
        const shown = await input.git
            .run('git', ['show', '-s', '--format=%H', 'HEAD'], options)
            .catch(() => undefined);
        return shown !== undefined && shown.exitCode === 0 ? shown.stdout.trim() : '';
    };
    const current = await input.ownership();
    if (!current.owned) {
        return {
            ok: false,
            reason: `the checkout lock is no longer confirmed (${current.reason})`,
        };
    }
    let headSha = await readHead();
    const sha = /^[0-9a-f]{40}$/u;
    let proven = sha.test(headSha) && headSha === input.head;
    if (!proven && sha.test(headSha) && input.postCommit.commit !== undefined) {
        proven = headSha === input.postCommit.commit;
    }
    if (!proven) {
        const shown = await input.git
            .run('git', ['show', '-s', '--format=%H%x1f%P%x1f%T%x1f%B', 'HEAD'], options)
            .catch(() => undefined);
        if (shown !== undefined && shown.exitCode === 0) {
            const [shownHead = '', parents = '', tree = '', ...messageParts] = shown.stdout.split('\u001f');
            const candidate = shownHead.trim();
            const expectedMessage = releaseCommitMessage({
                version: input.version,
                baselineTag: input.baselineTag,
                head: input.head,
                occurrence: input.occurrence,
                ...(input.excludedIssues === undefined ? {} : { excludedIssues: input.excludedIssues }),
            }).trim();
            proven =
                sha.test(candidate) &&
                    candidate !== input.head &&
                    parents.trim() === input.head &&
                    tree.trim() === input.expectedTree &&
                    messageParts.join('\u001f').trim() === expectedMessage &&
                    (input.postCommit.commit === undefined || candidate === input.postCommit.commit);
            if (proven)
                headSha = candidate;
        }
    }
    if (!proven) {
        return {
            ok: false,
            reason: `the current HEAD${headSha === '' ? '' : ` ${headSha}`} could not be proven to belong to this attempt`,
        };
    }
    if (headSha !== input.head) {
        const stillOwned = await input.ownership();
        if (!stillOwned.owned) {
            return {
                ok: false,
                reason: `the checkout lock is no longer confirmed (${stillOwned.reason})`,
            };
        }
        const reset = await input.git
            .run('git', ['reset', '--soft', input.head], options)
            .catch(() => undefined);
        if (reset === undefined || reset.exitCode !== 0) {
            return {
                ok: false,
                reason: `the created release commit could not be reset to ${input.head}: ${firstLine(reset?.stderr ?? '')}`,
            };
        }
        if ((await readHead()) !== input.head) {
            return {
                ok: false,
                reason: `HEAD could not be confirmed back at the planned head ${input.head}`,
            };
        }
    }
    const cleaned = await cleanupPreparedTree({
        root: input.root,
        git: input.git,
        head: input.head,
        owned: input.owned,
    });
    if (!cleaned) {
        return {
            ok: false,
            reason: 'restoring the confirmed own changes could not be confirmed',
        };
    }
    return { ok: true };
}
/**
 * Prepare one validated release commit in the automation checkout.
 *
 * The checkout lock is held for the whole preparation and released before the
 * commit waits for CI; busy or foreign locks and live reviews defer without
 * touching the checkout.
 */
export async function prepareRelease(input) {
    const runId = input.runId.trim();
    if (runId === '')
        return { ok: false, reason: 'prepare needs the runId that holds the checkout lock' };
    const runIdProblem = releaseRunIdProblem(runId, 'prepare');
    if (runIdProblem !== undefined)
        return { ok: false, reason: runIdProblem };
    if (!releaseJobEnabled(input.config)) {
        return {
            ok: false,
            reason: 'the release job is disabled in .dsh/backlog.json; no release was initiated',
        };
    }
    const nowMs = input.now ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const occurrence = input.occurrence ?? occurrenceOf(nowMs);
    const options = {
        cwd: input.root,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    };
    const acquired = await acquireCheckoutLock({
        root: input.root,
        job: 'release',
        runId,
        git: input.git,
        ttlMs: 10 * 60_000,
        waitMs: input.lockWaitMs ?? 0,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if (!acquired.acquired) {
        return {
            ok: false,
            deferred: true,
            reason: acquired.reason === 'busy'
                ? `the automation checkout lock is busy${acquired.holder === undefined ? '' : ` (held by ${acquired.holder.job} run ${acquired.holder.runId})`}; release preparation was deferred without touching the checkout`
                : `the automation checkout is on ${acquired.reason === 'branch' ? acquired.branch : acquired.revision}; release preparation needs the planned revision`,
        };
    }
    const stopHeartbeat = holdCheckoutLock(input.root, runId, 'release', acquired.lock.attempt, 10 * 60_000, undefined, input.signal);
    const checkoutOwnership = (signal = input.signal) => verifyCheckoutLock({
        root: input.root,
        runId,
        job: 'release',
        attempt: acquired.lock.attempt,
        git: input.git,
        ...(signal === undefined ? {} : { signal }),
    });
    let previous;
    let attemptState;
    let treeStarted = false;
    let owned = {};
    let plannedHead = '';
    const cleanFailedTree = async (reason, head) => {
        const ownership = await checkoutOwnership(undefined);
        if (!ownership.owned) {
            treeStarted = false;
            return `${reason}; the checkout lock is no longer confirmed (${ownership.reason}), so the checkout requires reconciliation`;
        }
        const cleaned = await cleanupPreparedTree({
            root: input.root,
            git: input.git,
            head,
            owned,
        });
        treeStarted = false;
        return cleaned
            ? reason
            : `${reason}; the checkout requires reconciliation because cleanup of its confirmed own changes could not be confirmed`;
    };
    try {
        const reviews = input.reviews;
        if (reviews === undefined || typeof reviews.live !== 'function') {
            return {
                ok: false,
                reason: 'the workflows review status service is unavailable; enable the dsh-studio-workflows row and start a fresh session',
            };
        }
        let liveReviews;
        try {
            liveReviews = await reviews.live(input.root);
        }
        catch (error) {
            return {
                ok: false,
                reason: `the live review state could not be read (${error instanceof Error ? error.message : String(error)}); enable the dsh-studio-workflows row and retry`,
            };
        }
        if (liveReviews.length > 0) {
            return {
                ok: false,
                deferred: true,
                reason: 'a live review is running in this checkout; release preparation was deferred so the build cannot interrupt it',
            };
        }
        const clean = await input.git.run('git', ['status', '--porcelain'], options);
        if (clean.exitCode !== 0) {
            return {
                ok: false,
                reason: `the checkout status could not be read: ${firstLine(clean.stderr)}`,
            };
        }
        if (clean.stdout.trim() !== '') {
            return {
                ok: false,
                reason: 'the automation checkout has uncommitted changes; release preparation needs a clean checkout',
            };
        }
        previous = await updateReleaseState(input.root, (current) => current);
        if (previous === undefined && input.gh !== undefined) {
            await statusRelease({
                root: input.root,
                git: input.git,
                gh: input.gh,
                token: input.token ?? '',
                ...(input.repository === undefined ? {} : { repository: input.repository }),
                now: nowMs,
                ...(input.signal === undefined ? {} : { signal: input.signal }),
            });
            previous = await updateReleaseState(input.root, (current) => current);
        }
        if (previous !== undefined) {
            if (activePhase(previous.phase) && previous.phase !== 'planned') {
                return {
                    ok: false,
                    phase: previous.phase,
                    reason: `an unfinished release for occurrence ${previous.occurrence} is ${previous.phase}; reconcile it with status before initiating another release`,
                };
            }
            if (previous.occurrence === occurrence &&
                (previous.phase === 'completed' ||
                    previous.phase === 'no_changes' ||
                    previous.phase === 'deferred' ||
                    previous.phase === 'blocked')) {
                return {
                    ok: false,
                    phase: previous.phase,
                    reason: `the daily occurrence ${occurrence} already concluded as ${previous.phase}; no second release is initiated for the same occurrence`,
                };
            }
            if (previous.phase === 'failed' && previous.lastErrorStage === 'ci') {
                return {
                    ok: false,
                    phase: previous.phase,
                    reason: 'the previous release failed in CI; do not initiate another version bump until the failed release is reconciled',
                };
            }
        }
        const plan = await planReleaseWindow({
            root: input.root,
            git: input.git,
            ...(input.gh === undefined ? {} : { gh: input.gh }),
            ...(input.token === undefined ? {} : { token: input.token }),
            runner: input.runner,
            ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        const repository = input.repository ??
            input.config.repository ??
            (await repositoryFromGh({
                root: input.root,
                ...(input.gh === undefined ? {} : { gh: input.gh }),
                ...(input.token === undefined ? {} : { token: input.token }),
                ...(input.signal === undefined ? {} : { signal: input.signal }),
            }));
        const base = {
            phase: 'failed',
            repository: repository ?? previous?.repository ?? '',
            occurrence,
            runId,
            ...(plan.baseline === undefined ? {} : { baseline: plan.baseline }),
            head: plan.head,
            version: plan.version ?? '',
            expectedIssues: plan.issues,
            now: nowMs,
        };
        if (plan.decision === 'no_changes') {
            const next = buildState(previous, { ...base, phase: 'no_changes' });
            await updateReleaseState(input.root, () => next);
            await writeReleaseReport(input.root, runId, {
                action: 'prepare',
                phase: 'no_changes',
                occurrence,
                head: plan.head,
                reason: plan.reason,
            });
            return { ok: false, phase: 'no_changes', reason: plan.reason, plan, state: next };
        }
        if (plan.decision === 'blocked') {
            const next = buildState(previous, {
                ...base,
                phase: 'blocked',
                lastErrorStage: 'plan',
                lastError: plan.reason,
            });
            await updateReleaseState(input.root, () => next);
            await writeReleaseReport(input.root, runId, {
                action: 'prepare',
                phase: 'blocked',
                occurrence,
                head: plan.head,
                version: plan.version ?? '',
                blockers: plan.blockers,
                reason: plan.reason,
            });
            return { ok: false, phase: 'blocked', reason: plan.reason, plan, state: next };
        }
        if (plan.deferred) {
            const next = buildState(previous, {
                ...base,
                phase: 'deferred',
                lastErrorStage: 'competing-release-pr',
                lastError: plan.reason,
            });
            await updateReleaseState(input.root, () => next);
            await writeReleaseReport(input.root, runId, {
                action: 'prepare',
                phase: 'deferred',
                occurrence,
                head: plan.head,
                version: plan.version ?? '',
                reason: plan.reason,
            });
            return {
                ok: false,
                deferred: true,
                phase: 'deferred',
                reason: plan.reason,
                plan,
                state: next,
            };
        }
        if (plan.version === undefined ||
            plan.baseline === undefined ||
            !/^[0-9a-f]{40}$/u.test(plan.head)) {
            fail('the planned release carries no complete version, baseline, and head');
        }
        if (repository === undefined || repository === '') {
            fail('the target repository could not be resolved for the release notes');
        }
        const version = plan.version;
        const baselineTag = plan.baseline.tag;
        const evidence = releaseEvidence(plan, repository);
        let notes;
        if (input.notes !== undefined) {
            notes = input.notes;
            const problems = validateReleaseNotes(notes, evidence);
            if (problems.length > 0) {
                return {
                    ok: false,
                    phase: previous?.phase,
                    reason: `the proposed release notes are invalid: ${problems.join('; ')}`,
                    plan,
                };
            }
        }
        else {
            notes = renderReleaseNotes(evidence, input.summary ?? '');
            const problems = validateReleaseNotes(notes, evidence);
            if (problems.length > 0) {
                fail(`the rendered release notes are invalid: ${problems.join('; ')}`);
            }
        }
        plannedHead = plan.head;
        const ownershipBeforePrepare = await checkoutOwnership();
        if (!ownershipBeforePrepare.owned) {
            const reason = `the checkout lock was lost before preparation (${ownershipBeforePrepare.reason}); no checkout change was made`;
            const next = buildState(previous, {
                ...base,
                phase: 'failed',
                lastErrorStage: 'checkout-lock',
                lastError: reason,
            });
            await updateReleaseState(input.root, () => next);
            await writeReleaseReport(input.root, runId, {
                action: 'prepare',
                phase: 'failed',
                stage: 'checkout-lock',
                reason,
            });
            return { ok: false, phase: 'failed', reason, plan, state: next };
        }
        const planned = buildState(previous, {
            ...base,
            phase: 'planned',
            version,
            baseline: plan.baseline,
        });
        attemptState = planned;
        await updateReleaseState(input.root, () => planned);
        const switched = await input.git.run('git', ['switch', '--detach', plan.head], options);
        if (switched.exitCode !== 0) {
            const next = buildState(planned, {
                ...base,
                phase: 'failed',
                version,
                baseline: plan.baseline,
                lastErrorStage: 'checkout',
                lastError: firstLine(switched.stderr),
            });
            await updateReleaseState(input.root, () => next);
            await writeReleaseReport(input.root, runId, {
                action: 'prepare',
                phase: 'failed',
                stage: 'checkout',
                reason: firstLine(switched.stderr),
            });
            return {
                ok: false,
                phase: 'failed',
                reason: `the planned head could not be checked out: ${firstLine(switched.stderr)}`,
                plan,
                state: next,
            };
        }
        const prepared = await prepareReleaseTree({
            root: input.root,
            git: input.git,
            runner: input.runner,
            head: plan.head,
            version,
            baselineTag: plan.baseline.tag,
            notes,
            ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        owned = prepared.owned;
        treeStarted = true;
        if (!prepared.ok || prepared.tree === undefined) {
            const reason = await cleanFailedTree(prepared.reason ?? 'release preparation failed', plan.head);
            const next = buildState(planned, {
                ...base,
                phase: 'failed',
                version,
                baseline: plan.baseline,
                lastErrorStage: 'prepare',
                lastError: reason,
            });
            await updateReleaseState(input.root, () => next);
            await writeReleaseReport(input.root, runId, {
                action: 'prepare',
                phase: 'failed',
                stage: 'prepare',
                reason,
            });
            return {
                ok: false,
                phase: 'failed',
                reason,
                plan,
                state: next,
            };
        }
        const gate = await runReleaseGate({
            root: input.root,
            runner: input.runner,
            expectedIssues: plan.issues,
            excludedIssues: plan.excludedIssues,
            baselineTag: plan.baseline.tag,
            ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        if (!gate.ok) {
            const stage = gate.failedStage ?? 'gate';
            const reason = await cleanFailedTree(gate.reason ?? `the release gate failed at ${stage}`, plan.head);
            const next = buildState(planned, {
                ...base,
                phase: 'failed',
                version,
                baseline: plan.baseline,
                lastErrorStage: stage,
                lastError: reason,
            });
            await updateReleaseState(input.root, () => next);
            await writeReleaseReport(input.root, runId, {
                action: 'prepare',
                phase: 'failed',
                stage,
                gate,
            });
            return {
                ok: false,
                phase: 'failed',
                reason,
                plan,
                gate,
                state: next,
            };
        }
        const ownershipBeforeCommit = await checkoutOwnership();
        if (!ownershipBeforeCommit.owned) {
            const reason = `the checkout lock was lost before the release commit (${ownershipBeforeCommit.reason}); no release commit was created and the prepared checkout requires reconciliation`;
            const next = buildState(planned, {
                ...base,
                phase: 'failed',
                lastErrorStage: 'checkout-lock',
                lastError: reason,
            });
            await updateReleaseState(input.root, () => next);
            await writeReleaseReport(input.root, runId, {
                action: 'prepare',
                phase: 'failed',
                stage: 'checkout-lock',
                reason,
            });
            return { ok: false, phase: 'failed', reason, plan, gate, state: next };
        }
        const committed = await stageAndCommitRelease({
            root: input.root,
            git: input.git,
            head: plan.head,
            version,
            baselineTag,
            occurrence,
            excludedIssues: plan.excludedIssues,
            expectedTree: prepared.tree,
            ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        if (!committed.ok) {
            let reason = committed.reason;
            if (committed.postCommit !== undefined) {
                const reconciled = await reconcileFailedCommit({
                    root: input.root,
                    git: input.git,
                    head: plan.head,
                    expectedTree: prepared.tree,
                    version,
                    baselineTag,
                    occurrence,
                    ...(plan.excludedIssues === undefined ? {} : { excludedIssues: plan.excludedIssues }),
                    postCommit: committed.postCommit,
                    owned,
                    ownership: () => verifyCheckoutLock({
                        root: input.root,
                        runId,
                        job: 'release',
                        attempt: acquired.lock.attempt,
                        git: input.git,
                    }),
                });
                treeStarted = false;
                if (!reconciled.ok) {
                    reason = `${committed.reason}; the checkout requires reconciliation: ${reconciled.reason}`;
                }
            }
            else {
                reason = await cleanFailedTree(committed.reason, plan.head);
            }
            const next = buildState(planned, {
                ...base,
                phase: 'failed',
                version,
                baseline: plan.baseline,
                lastErrorStage: 'commit',
                lastError: reason,
            });
            await updateReleaseState(input.root, () => next);
            await writeReleaseReport(input.root, runId, {
                action: 'prepare',
                phase: 'failed',
                stage: 'commit',
                reason,
            });
            return { ok: false, phase: 'failed', reason, plan, gate, state: next };
        }
        const preparedAt = new Date(nowMs).toISOString();
        const next = {
            ...buildState(planned, {
                ...base,
                phase: 'prepared',
                version,
                baseline: plan.baseline,
            }),
            preparedCommit: committed.commit,
            preparedTree: committed.tree,
            timestamps: {
                ...planned.timestamps,
                updatedAt: preparedAt,
                phaseChangedAt: preparedAt,
                preparedAt,
            },
        };
        const saved = await updateReleaseState(input.root, () => next);
        attemptState = saved ?? next;
        await writeReleaseReport(input.root, runId, {
            action: 'prepare',
            phase: 'prepared',
            occurrence,
            head: plan.head,
            version,
            baseline: plan.baseline,
            commit: committed.commit,
            tree: committed.tree,
            expectedIssues: plan.issues,
            gate: { ok: true, stages: gate.stages, closeout: gate.closeout },
        }).catch(() => undefined);
        return {
            ok: true,
            phase: 'prepared',
            commit: committed.commit,
            tree: committed.tree,
            version,
            plan,
            gate,
            state: saved ?? next,
        };
    }
    catch (error) {
        let reason = error instanceof Error ? error.message : String(error);
        if (treeStarted && plannedHead !== '') {
            try {
                reason = await cleanFailedTree(reason, plannedHead);
            }
            catch {
                reason = `${reason}; the checkout requires reconciliation because cleanup could not be confirmed`;
            }
        }
        await writeReleaseReport(input.root, runId, {
            action: 'prepare',
            phase: 'failed',
            stage: 'exception',
            reason,
        }).catch(() => undefined);
        const retained = attemptState ??
            (previous !== undefined && activePhase(previous.phase) && previous.occurrence === occurrence
                ? previous
                : undefined);
        if (retained !== undefined || plannedHead !== '') {
            const initial = initialReleaseState({
                repository: retained?.repository ?? '',
                occurrence,
                runId,
                head: plannedHead === '' ? (retained?.head ?? '0'.repeat(40)) : plannedHead,
                version: retained?.version ?? '',
                expectedIssues: retained?.expectedIssues ?? [],
                phase: 'failed',
                now: nowMs,
            });
            const failed = {
                ...initial,
                ...(retained?.baseline === undefined ? {} : { baseline: retained.baseline }),
                ...(retained?.preparedCommit === undefined
                    ? {}
                    : { preparedCommit: retained.preparedCommit }),
                ...(retained?.preparedTree === undefined ? {} : { preparedTree: retained.preparedTree }),
                ...(retained?.workflowRun === undefined ? {} : { workflowRun: retained.workflowRun }),
                ...(retained?.escalation === undefined ? {} : { escalation: retained.escalation }),
                timestamps: {
                    ...(retained?.timestamps ?? initial.timestamps),
                    updatedAt: nowIso,
                    phaseChangedAt: nowIso,
                },
                lastErrorStage: 'exception',
                lastError: reason,
            };
            await updateReleaseState(input.root, () => failed).catch(() => undefined);
            return { ok: false, phase: 'failed', reason, state: failed };
        }
        return { ok: false, reason };
    }
    finally {
        stopHeartbeat();
        await releaseCheckoutLock(input.root, runId, 'release', acquired.lock.attempt);
    }
}
