import { samePath } from './checkout.js';
import { readBacklogConfig } from './config.js';
import { appTokenEnv } from './github.js';
import { appPushUrl, pushEnvironment } from './implementation.js';
import { competingReleasePullRequest, paginatedGhApi } from './release.js';
import { releaseJobEnabled } from './release-gate.js';
import { readReleaseState, redactReleaseSecrets, releaseRunIdProblem, updateReleaseState, writeReleaseReport, } from './release-state.js';
import { acquireCheckoutLock, holdCheckoutLock, readTaskBinding, releaseCheckoutLock, verifyCheckoutLock, } from './state.js';
/**
 * Guarded publication of one prepared release commit through the GitHub App
 * installation token. Only the exact validated commit may fast-forward
 * `refs/heads/main`; no tag is pushed, no forced update is issued, and the
 * job-enabled flag is read on entry and again immediately before the push.
 */
const SHA = /^[0-9a-f]{40}$/u;
function firstLine(text) {
    return text.trim().split('\n')[0]?.trim() ?? '';
}
/** Read one ref from the app push URL with the installation token in the environment. */
export async function remoteRef(input) {
    const listed = await input.git.run('git', ['ls-remote', input.url, input.ref], {
        cwd: input.root,
        env: pushEnvironment(input.token),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if (listed.exitCode !== 0) {
        return {
            ok: false,
            reason: `the remote ref ${input.ref} could not be read: ${firstLine(redactReleaseSecrets(listed.stderr))}`,
        };
    }
    const line = listed.stdout
        .split(/\r?\n/u)
        .map((entry) => entry.trim())
        .find((entry) => entry !== '');
    if (line === undefined)
        return { ok: true };
    const sha = line.split(/\s+/u)[0] ?? '';
    return SHA.test(sha)
        ? { ok: true, sha }
        : { ok: false, reason: `the remote returned an unreadable ref for ${input.ref}` };
}
/** The current commit of `refs/heads/main` on the app push URL. */
export function remoteHead(input) {
    return remoteRef({ ...input, ref: 'refs/heads/main' });
}
/** Whether the expected release tag currently exists on the remote and where it points. */
export async function remoteTag(input) {
    const ref = `refs/tags/v${input.version}`;
    const direct = await remoteRef({ ...input, ref });
    if (!direct.ok)
        return {
            ok: false,
            exists: false,
            ...(direct.reason === undefined ? {} : { reason: direct.reason }),
        };
    const peeled = await remoteRef({ ...input, ref: `${ref}^{}` });
    if (!peeled.ok)
        return {
            ok: false,
            exists: false,
            ...(peeled.reason === undefined ? {} : { reason: peeled.reason }),
        };
    if (direct.sha === undefined && peeled.sha === undefined)
        return { ok: true, exists: false };
    return {
        ok: true,
        exists: true,
        ...(peeled.sha === undefined ? {} : { target: peeled.sha }),
        ...(peeled.sha === undefined && direct.sha !== undefined ? { target: direct.sha } : {}),
    };
}
function phaseRank(phase) {
    const order = [
        'planned',
        'prepared',
        'push_pending',
        'ci_pending',
        'published',
        'closing_issues',
        'completed',
    ];
    return order.indexOf(phase);
}
function githubRepositoryOf(url) {
    const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/iu.exec(url.trim());
    if (match?.[1] === undefined || match[2] === undefined)
        return undefined;
    return `${match[1]}/${match[2]}`.toLowerCase();
}
async function githubReleaseExists(input) {
    if (input.gh === undefined) {
        return {
            ok: false,
            exists: false,
            reason: 'the GitHub CLI seam is unavailable; the existing GitHub Release cannot be ruled out',
        };
    }
    const tagName = `v${input.version}`;
    let entries;
    try {
        entries = await paginatedGhApi({
            gh: input.gh,
            root: input.root,
            tokenOptions: {
                cwd: input.root,
                env: appTokenEnv(input.token),
                ...(input.signal === undefined ? {} : { signal: input.signal }),
            },
            endpoint: `repos/${input.repository}/releases?per_page=100`,
            what: 'the repository releases',
        });
    }
    catch (error) {
        return {
            ok: false,
            exists: false,
            reason: redactReleaseSecrets(error instanceof Error ? error.message : String(error)),
        };
    }
    let exists = false;
    let draft = false;
    for (const entry of entries) {
        if (typeof entry !== 'object' ||
            entry === null ||
            Array.isArray(entry) ||
            typeof entry.tag_name !== 'string' ||
            typeof entry.draft !== 'boolean') {
            return {
                ok: false,
                exists: false,
                reason: `the repository releases for ${input.repository} returned a malformed release entry`,
            };
        }
        const release = entry;
        if (release.tag_name !== tagName)
            continue;
        exists = true;
        if (release.draft)
            draft = true;
    }
    if (!exists)
        return { ok: true, exists: false };
    return draft ? { ok: true, exists: true, draft: true } : { ok: true, exists: true };
}
/** Reconcile an attempted fast-forward push against remote `main`. */
export async function reconcilePushOutcome(input) {
    const head = await remoteHead({
        root: input.root,
        git: input.git,
        url: input.url,
        token: input.token,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if (!head.ok || head.sha === undefined) {
        return { outcome: 'unresolved', reason: head.reason ?? 'the remote main carries no commit' };
    }
    if (head.sha === input.commit)
        return { outcome: 'accepted', head: head.sha };
    if (head.sha === input.expectedHead)
        return { outcome: 'not_accepted', head: head.sha };
    const fetched = await input.git.run('git', ['fetch', '--quiet', '--no-tags', input.url, head.sha], {
        cwd: input.root,
        env: pushEnvironment(input.token),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if (fetched.exitCode !== 0) {
        return {
            outcome: 'unresolved',
            reason: `the remote history at ${head.sha.slice(0, 12)} could not be fetched: ${firstLine(redactReleaseSecrets(fetched.stderr))}`,
        };
    }
    const ancestor = await input.git.run('git', ['merge-base', '--is-ancestor', input.commit, head.sha], {
        cwd: input.root,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if (ancestor.exitCode === 0)
        return { outcome: 'accepted', head: head.sha };
    if (ancestor.exitCode === 1)
        return { outcome: 'advanced', head: head.sha };
    return {
        outcome: 'unresolved',
        reason: `the ancestry of ${input.commit.slice(0, 12)} in remote main could not be checked: ${firstLine(redactReleaseSecrets(ancestor.stderr))}`,
    };
}
function pushFailureReason(result) {
    if (result.timedOut === true)
        return 'the push timed out before its remote outcome could be confirmed';
    return `the release commit could not be pushed: ${firstLine(redactReleaseSecrets(result.stderr)) || `exit ${String(result.exitCode)}`}`;
}
function withPhase(state, phase, nowIso, extra = {}) {
    const changed = state.phase !== phase;
    const workflowRun = extra.workflowRun ?? state.workflowRun;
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
        ...(workflowRun === undefined ? {} : { workflowRun }),
        ...(state.escalation === undefined ? {} : { escalation: state.escalation }),
        timestamps: {
            ...state.timestamps,
            updatedAt: nowIso,
            ...(changed ? { phaseChangedAt: nowIso } : {}),
            ...(extra.pushedAt === undefined ? {} : { pushedAt: extra.pushedAt }),
        },
        ...(extra.lastErrorStage === undefined ? {} : { lastErrorStage: extra.lastErrorStage }),
        ...(extra.lastError === undefined ? {} : { lastError: extra.lastError }),
    };
}
async function persistState(root, state, allowBackward = false) {
    const saved = await updateReleaseState(root, (current) => {
        if (current !== undefined &&
            (current.runId !== state.runId ||
                current.version !== state.version ||
                current.preparedCommit !== state.preparedCommit)) {
            throw new Error('backlog release: the durable release state changed for another release while publishing; nothing was pushed');
        }
        if (current === undefined)
            return state;
        const { pushedAt: storedPushedAt, ...storedTimestamps } = current.timestamps;
        const currentRank = phaseRank(current.phase);
        const incomingRank = phaseRank(state.phase);
        const ahead = !allowBackward &&
            current.phase !== state.phase &&
            (current.phase === 'failed' ||
                current.phase === 'blocked' ||
                current.phase === 'no_changes' ||
                current.phase === 'deferred' ||
                (currentRank >= 0 && incomingRank >= 0 && currentRank > incomingRank));
        const phase = ahead ? current.phase : state.phase;
        return {
            ...current,
            ...state,
            phase,
            ...(current.workflowRun === undefined
                ? state.workflowRun === undefined
                    ? {}
                    : { workflowRun: state.workflowRun }
                : { workflowRun: current.workflowRun }),
            ...(current.escalation === undefined
                ? state.escalation === undefined
                    ? {}
                    : { escalation: state.escalation }
                : { escalation: current.escalation }),
            ...(ahead
                ? {
                    ...(current.lastErrorStage === undefined
                        ? {}
                        : { lastErrorStage: current.lastErrorStage }),
                    ...(current.lastError === undefined ? {} : { lastError: current.lastError }),
                }
                : {}),
            timestamps: {
                ...(allowBackward ? storedTimestamps : current.timestamps),
                ...state.timestamps,
                ...(phase === current.phase ? { phaseChangedAt: current.timestamps.phaseChangedAt } : {}),
                ...(allowBackward || storedPushedAt === undefined || state.timestamps.pushedAt !== undefined
                    ? {}
                    : { pushedAt: storedPushedAt }),
            },
        };
    });
    return saved ?? state;
}
/**
 * Publish the validated release commit to `main` through the app token.
 *
 * The checkout lock is held only for the verification and push. After GitHub
 * accepts the commit the phase becomes `ci_pending` and the lock is released;
 * CI observation never holds the checkout lock.
 */
export async function publishPreparedRelease(input) {
    const runId = input.runId.trim();
    if (runId === '')
        return { ok: false, reason: 'publish needs the runId that holds the checkout lock' };
    const runIdProblem = releaseRunIdProblem(runId, 'publish');
    if (runIdProblem !== undefined)
        return { ok: false, reason: runIdProblem };
    const jobId = typeof input.jobId === 'string' ? input.jobId : '';
    const readConfigAt = (root) => input.readConfig !== undefined
        ? input.readConfig(root)
        : samePath(root, input.root) && input.config !== undefined
            ? input.config
            : readBacklogConfig(root);
    const authorization = async () => {
        const binding = await readTaskBinding(input.root);
        if (binding === undefined || !samePath(binding.checkout, input.root))
            return 'checkout';
        if (!releaseJobEnabled(readConfigAt(input.root), jobId) || binding.jobs[jobId] === undefined) {
            return 'disabled';
        }
        const mainRoot = binding.mainRoot?.trim();
        if (mainRoot === undefined || mainRoot === '' || samePath(mainRoot, input.root))
            return 'ok';
        return releaseJobEnabled(readConfigAt(mainRoot), jobId) ? 'ok' : 'disabled';
    };
    const deniedReason = (result, disabled) => result === 'disabled'
        ? disabled
        : 'this working root is not the automation checkout assigned by the saved task binding; no release commit was published';
    const initialAuthorization = await authorization();
    if (initialAuthorization !== 'ok') {
        return {
            ok: false,
            reason: deniedReason(initialAuthorization, 'the release job is disabled in .dsh/backlog.json; no release commit was published'),
        };
    }
    const initial = await readReleaseState(input.root);
    if (initial === undefined) {
        return {
            ok: false,
            reason: 'no durable release state exists; plan and prepare a release first',
        };
    }
    if (initial.preparedCommit === undefined || initial.preparedTree === undefined) {
        return {
            ok: false,
            phase: initial.phase,
            reason: 'the release state carries no prepared commit and tree',
        };
    }
    if (initial.phase === 'ci_pending' ||
        initial.phase === 'published' ||
        initial.phase === 'closing_issues' ||
        initial.phase === 'completed') {
        return {
            ok: false,
            accepted: true,
            phase: initial.phase,
            reason: `the release commit was already accepted by GitHub (${initial.phase}); observe it with status instead of publishing again`,
        };
    }
    if (initial.phase !== 'prepared' && initial.phase !== 'push_pending') {
        return {
            ok: false,
            phase: initial.phase,
            reason: `the release is ${initial.phase}; only a prepared release can be published`,
        };
    }
    const commit = initial.preparedCommit;
    const tree = initial.preparedTree;
    const head = initial.head;
    const version = initial.version;
    const nowMs = input.now ?? Date.now();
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
        waitMs: input.waitMs ?? 0,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if (!acquired.acquired) {
        return {
            ok: false,
            deferred: true,
            reason: acquired.reason === 'busy'
                ? `the automation checkout lock is busy${acquired.holder === undefined ? '' : ` (held by ${acquired.holder.job} run ${acquired.holder.runId})`}; publication was deferred without pushing`
                : `the automation checkout is on ${acquired.reason === 'branch' ? acquired.branch : acquired.revision}; publication needs the prepared checkout`,
        };
    }
    const stopHeartbeat = holdCheckoutLock(input.root, runId, 'release', acquired.lock.attempt, 10 * 60_000, undefined, input.signal);
    const ownsCheckoutLock = async () => (await verifyCheckoutLock({
        root: input.root,
        runId,
        job: 'release',
        attempt: acquired.lock.attempt,
        git: input.git,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    })).owned;
    try {
        const lockedAuthorization = await authorization();
        if (lockedAuthorization !== 'ok') {
            return {
                ok: false,
                phase: initial.phase,
                reason: deniedReason(lockedAuthorization, 'the release job was disabled before publication; no release commit was published'),
            };
        }
        const state = await readReleaseState(input.root);
        if (state === undefined ||
            state.preparedCommit !== commit ||
            state.preparedTree !== tree ||
            state.version !== version ||
            state.head !== head) {
            return {
                ok: false,
                reason: 'the durable release state changed before publication; nothing was pushed',
            };
        }
        const object = await input.git.run('git', ['rev-parse', '--verify', `${commit}^{commit}`], options);
        if (object.exitCode !== 0 || object.stdout.trim() !== commit) {
            return {
                ok: false,
                reason: `the prepared release commit ${commit} is not present in the checkout; nothing was pushed`,
            };
        }
        const parents = await input.git.run('git', ['rev-list', '--parents', '-n', '1', commit], options);
        const ids = parents.stdout
            .trim()
            .split(/\s+/u)
            .filter((value) => value !== '');
        if (parents.exitCode !== 0 || ids.length !== 2 || ids[0] !== commit || ids[1] !== head) {
            return {
                ok: false,
                reason: `the release commit ${commit} is not the sole child of the planned head ${head}; nothing was pushed`,
            };
        }
        const treeRead = await input.git.run('git', ['rev-parse', `${commit}^{tree}`], options);
        if (treeRead.exitCode !== 0 || treeRead.stdout.trim() !== tree) {
            return {
                ok: false,
                reason: `the prepared commit tree ${treeRead.stdout.trim()} differs from the validated tree ${tree}; nothing was pushed`,
            };
        }
        let url;
        try {
            url = await appPushUrl({
                root: input.root,
                git: input.git,
                ...(input.signal === undefined ? {} : { signal: input.signal }),
            });
        }
        catch (error) {
            return {
                ok: false,
                reason: redactReleaseSecrets(error instanceof Error ? error.message : String(error)),
            };
        }
        const remote = { root: input.root, git: input.git, url, token: input.token };
        const destination = githubRepositoryOf(url);
        if (destination === undefined ||
            state.repository.trim() === '' ||
            destination !== state.repository.trim().toLowerCase()) {
            return {
                ok: false,
                phase: state.phase,
                commit,
                reason: `the push destination ${destination ?? 'unreadable'} does not match the prepared release repository ${state.repository === '' ? 'unrecorded' : state.repository}; nothing was pushed`,
                state,
            };
        }
        if (state.phase === 'push_pending') {
            const reconciled = await reconcilePushOutcome({
                ...remote,
                commit,
                expectedHead: head,
                ...(input.signal === undefined ? {} : { signal: input.signal }),
            });
            if (reconciled.outcome === 'accepted') {
                const nowIso = new Date(nowMs).toISOString();
                const next = withPhase(state, 'ci_pending', nowIso);
                const saved = await persistState(input.root, next);
                await writeReleaseReport(input.root, `${runId}-publish`, {
                    action: 'publish',
                    phase: 'ci_pending',
                    reconciled: true,
                    commit,
                    head,
                    version,
                });
                return { ok: true, accepted: true, phase: saved.phase, commit, state: saved };
            }
            if (reconciled.outcome === 'unresolved') {
                return {
                    ok: false,
                    pending: true,
                    phase: 'push_pending',
                    commit,
                    reason: `the previous push outcome could not be confirmed (${reconciled.reason}); the release stays push_pending and is not pushed again`,
                    state,
                };
            }
            if (reconciled.outcome === 'advanced') {
                const nowIso = new Date(nowMs).toISOString();
                const reason = `remote main advanced to ${reconciled.head}; the stale release commit is not pushed and a new plan is required`;
                const next = withPhase(state, 'failed', nowIso, {
                    lastErrorStage: 'push',
                    lastError: reason,
                });
                const saved = await persistState(input.root, next);
                await writeReleaseReport(input.root, `${runId}-publish`, {
                    action: 'publish',
                    phase: 'failed',
                    stage: 'push',
                    reason,
                });
                return { ok: false, phase: 'failed', commit, reason, state: saved };
            }
            // Reconciled as not accepted: remote main is still the planned head, so
            // the guarded retry below is not blind.
        }
        const currentHead = await remoteHead({
            ...remote,
            ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        if (!currentHead.ok || currentHead.sha === undefined) {
            return {
                ok: false,
                pending: state.phase === 'push_pending',
                phase: state.phase,
                commit,
                reason: `remote main could not be read before publication: ${currentHead.reason ?? 'no commit'}; nothing was pushed`,
                state,
            };
        }
        if (currentHead.sha !== head) {
            const nowIso = new Date(nowMs).toISOString();
            const reason = currentHead.sha === commit
                ? `remote main already carries the release commit ${commit}; observe it with status instead of pushing again`
                : `remote main is at ${currentHead.sha}, not the planned head ${head}; the stale release commit is not published and a new plan is required`;
            if (currentHead.sha === commit) {
                return { ok: false, accepted: true, phase: state.phase, commit, reason, state };
            }
            const next = withPhase(state, 'failed', nowIso, {
                lastErrorStage: 'preflight',
                lastError: reason,
            });
            const saved = await persistState(input.root, next);
            await writeReleaseReport(input.root, `${runId}-publish`, {
                action: 'publish',
                phase: 'failed',
                stage: 'preflight',
                reason,
            });
            return { ok: false, phase: 'failed', commit, reason, state: saved };
        }
        const tag = await remoteTag({
            ...remote,
            version,
            ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        if (!tag.ok) {
            return {
                ok: false,
                pending: state.phase === 'push_pending',
                phase: state.phase,
                commit,
                reason: `the expected release tag v${version} could not be checked: ${tag.reason ?? 'unreadable'} ; nothing was pushed`,
                state,
            };
        }
        if (tag.exists) {
            return {
                ok: false,
                pending: state.phase === 'push_pending',
                phase: state.phase,
                commit,
                reason: `the release tag v${version} already exists${tag.target === undefined ? '' : ` at ${tag.target}`}; reconcile it with status instead of publishing again`,
                state,
            };
        }
        const release = await githubReleaseExists({
            gh: input.gh,
            root: input.root,
            repository: destination,
            token: input.token,
            version,
            ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        if (!release.ok) {
            return {
                ok: false,
                pending: state.phase === 'push_pending',
                phase: state.phase,
                commit,
                reason: `the existing GitHub Release v${version} could not be ruled out (${release.reason ?? 'unreadable'}); nothing was pushed`,
                state,
            };
        }
        if (release.exists) {
            return {
                ok: false,
                pending: state.phase === 'push_pending',
                phase: state.phase,
                commit,
                reason: `the GitHub Release v${version} already exists${release.draft === true ? ' as a draft' : ''}; reconcile it with status instead of publishing again`,
                state,
            };
        }
        if (input.gh === undefined) {
            return {
                ok: false,
                pending: state.phase === 'push_pending',
                phase: state.phase,
                commit,
                reason: 'the open release pull requests could not be confirmed (the GitHub CLI seam is unavailable); nothing was pushed',
                state,
            };
        }
        let competing;
        try {
            competing = await competingReleasePullRequest({
                gh: input.gh,
                root: input.root,
                tokenOptions: {
                    cwd: input.root,
                    env: appTokenEnv(input.token),
                    ...(input.signal === undefined ? {} : { signal: input.signal }),
                },
            });
        }
        catch (error) {
            return {
                ok: false,
                pending: state.phase === 'push_pending',
                phase: state.phase,
                commit,
                reason: `the open release pull requests could not be confirmed (${redactReleaseSecrets(error instanceof Error ? error.message : String(error))}); nothing was pushed`,
                state,
            };
        }
        if (competing !== undefined) {
            return {
                ok: false,
                deferred: true,
                phase: state.phase,
                commit,
                reason: `the open competing release pull request #${String(competing)} defers publication until the competing release is resolved; nothing was pushed`,
                state,
            };
        }
        const beforePublication = await authorization();
        if (beforePublication !== 'ok') {
            return {
                ok: false,
                phase: state.phase,
                reason: deniedReason(beforePublication, 'the release job was disabled immediately before publication; no release commit was published'),
            };
        }
        if (!(await ownsCheckoutLock())) {
            return {
                ok: false,
                phase: state.phase,
                commit,
                reason: 'the checkout lock was lost before publication; no release commit was published',
                state,
            };
        }
        const nowIso = new Date(nowMs).toISOString();
        const pendingState = withPhase(state, 'push_pending', nowIso, { pushedAt: nowIso });
        let saved = await persistState(input.root, pendingState);
        await writeReleaseReport(input.root, `${runId}-publish`, {
            action: 'publish',
            phase: 'push_pending',
            commit,
            head,
            version,
        });
        const beforePush = await authorization();
        if (beforePush !== 'ok') {
            const reverted = withPhase({
                ...saved,
                phase: 'prepared',
                timestamps: { ...state.timestamps, phaseChangedAt: nowIso },
            }, 'prepared', new Date(nowMs + 1).toISOString());
            saved = await persistState(input.root, reverted, true);
            await writeReleaseReport(input.root, `${runId}-publish`, {
                action: 'publish',
                phase: 'prepared',
                reason: 'disabled immediately before push',
            });
            return {
                ok: false,
                phase: 'prepared',
                commit,
                reason: deniedReason(beforePush, 'the release job was disabled immediately before push; no release commit was published'),
                state: saved,
            };
        }
        if (!(await ownsCheckoutLock())) {
            const reason = 'the checkout lock was lost immediately before push; no release commit was published';
            saved = await persistState(input.root, withPhase(saved, 'failed', new Date(nowMs + 1).toISOString(), {
                lastErrorStage: 'checkout-lock',
                lastError: reason,
            }));
            await writeReleaseReport(input.root, `${runId}-publish`, {
                action: 'publish',
                phase: 'failed',
                stage: 'checkout-lock',
                reason,
            });
            return { ok: false, phase: 'failed', commit, reason, state: saved };
        }
        const pushed = await input.git.run('git', [
            '-c',
            'push.followTags=false',
            'push',
            `--force-with-lease=refs/heads/main:${head}`,
            url,
            `${commit}:refs/heads/main`,
        ], {
            cwd: input.root,
            env: pushEnvironment(input.token),
            ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        const confirmedAt = new Date(nowMs + 2).toISOString();
        if (pushed.exitCode === 0 && pushed.timedOut !== true) {
            const confirmed = await remoteHead({
                ...remote,
                ...(input.signal === undefined ? {} : { signal: input.signal }),
            });
            if (confirmed.ok && confirmed.sha === commit) {
                const next = withPhase(saved, 'ci_pending', confirmedAt);
                saved = await persistState(input.root, next);
                await writeReleaseReport(input.root, `${runId}-publish`, {
                    action: 'publish',
                    phase: 'ci_pending',
                    commit,
                    head,
                    version,
                });
                return { ok: true, accepted: true, phase: saved.phase, commit, state: saved };
            }
            if (confirmed.ok && confirmed.sha !== undefined) {
                const reconciled = await reconcilePushOutcome({
                    ...remote,
                    commit,
                    expectedHead: head,
                    ...(input.signal === undefined ? {} : { signal: input.signal }),
                });
                if (reconciled.outcome === 'accepted') {
                    const next = withPhase(saved, 'ci_pending', confirmedAt);
                    saved = await persistState(input.root, next);
                    await writeReleaseReport(input.root, `${runId}-publish`, {
                        action: 'publish',
                        phase: 'ci_pending',
                        commit,
                        head,
                        version,
                        remoteHead: confirmed.sha,
                    });
                    return { ok: true, accepted: true, phase: saved.phase, commit, state: saved };
                }
                if (reconciled.outcome === 'unresolved') {
                    return {
                        ok: false,
                        pending: true,
                        phase: 'push_pending',
                        commit,
                        reason: `the push reported success but its remote ancestry could not be confirmed (${reconciled.reason}); the outcome stays pending reconciliation`,
                        state: saved,
                    };
                }
            }
            return {
                ok: false,
                pending: true,
                phase: 'push_pending',
                commit,
                reason: 'the push reported success but remote main does not yet show the release commit; the outcome stays pending reconciliation',
                state: saved,
            };
        }
        const reconciled = await reconcilePushOutcome({
            ...remote,
            commit,
            expectedHead: head,
            ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        if (reconciled.outcome === 'accepted') {
            const next = withPhase(saved, 'ci_pending', confirmedAt);
            saved = await persistState(input.root, next);
            await writeReleaseReport(input.root, `${runId}-publish`, {
                action: 'publish',
                phase: 'ci_pending',
                reconciled: true,
                commit,
                head,
                version,
            });
            return { ok: true, accepted: true, phase: saved.phase, commit, state: saved };
        }
        if (pushed.timedOut === true || reconciled.outcome === 'unresolved') {
            return {
                ok: false,
                pending: true,
                phase: 'push_pending',
                commit,
                reason: `${pushFailureReason(pushed)}; the release stays push_pending until remote main is reconciled`,
                state: saved,
            };
        }
        const reason = reconciled.outcome === 'advanced'
            ? `remote main advanced to ${reconciled.head}; the stale release commit was not published`
            : `${pushFailureReason(pushed)}; remote main is still at the planned head ${head}`;
        const next = withPhase(saved, 'failed', confirmedAt, {
            lastErrorStage: 'push',
            lastError: reason,
        });
        saved = await persistState(input.root, next);
        await writeReleaseReport(input.root, `${runId}-publish`, {
            action: 'publish',
            phase: 'failed',
            stage: 'push',
            reason,
        });
        return { ok: false, phase: 'failed', commit, reason, state: saved };
    }
    catch (error) {
        const reason = redactReleaseSecrets(error instanceof Error ? error.message : String(error));
        await writeReleaseReport(input.root, `${runId}-publish`, {
            action: 'publish',
            phase: 'failed',
            stage: 'exception',
            reason,
        }).catch(() => undefined);
        return { ok: false, reason };
    }
    finally {
        stopHeartbeat();
        await releaseCheckoutLock(input.root, runId, 'release', acquired.lock.attempt);
    }
}
