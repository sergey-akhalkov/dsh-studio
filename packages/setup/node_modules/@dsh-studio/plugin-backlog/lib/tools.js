import { existsSync } from 'node:fs';
import { provisionAutomationCheckout, validateAutomationCheckout } from './checkout.js';
import { activeClaim, claimRef, createClaim, holdsOpenClaim, releaseClaim } from './claim.js';
import { copyRegistryToCheckout } from './config.js';
import { appTokenEnv, mintInstallationToken, readPrivateKey, } from './github.js';
import { runPreflight } from './preflight.js';
import { applyBacklogTasks, OLD_RETRO_REMEDY } from './schedule.js';
import { acquireCheckoutLock, acquireLease, appendJournalEntry, checkoutLockFile, ensureStateDirectory, holdCheckoutLock, readClaimRecord, releaseCheckoutLock, releaseLease, writeIdentity, } from './state.js';
const JSON_OUTPUT = {
    schema: { type: 'object', additionalProperties: true },
    render: (_args, value) => [
        { type: 'text', text: JSON.stringify(value, null, 2) },
    ],
};
/** Mint one installation token for this call from the profile secret. */
async function appToken(seams, root, signal) {
    const config = seams.readConfig(root);
    const privateKey = await readPrivateKey(seams.credentials, config.app.privateKeySecret);
    return (await mintInstallationToken({
        appId: config.app.appId,
        installationId: config.app.installationId,
        privateKey,
        api: seams.api,
        now: seams.now(),
        ...(signal === undefined ? {} : { signal }),
    })).token;
}
async function repositoryOf(seams, root, config, token, signal) {
    if (config.repository !== undefined)
        return config.repository;
    const view = await seams.gh.run('gh', ['repo', 'view', '--json', 'nameWithOwner'], {
        cwd: root,
        env: appTokenEnv(token),
        ...(signal === undefined ? {} : { signal }),
    });
    const name = view.exitCode === 0
        ? JSON.parse(view.stdout).nameWithOwner
        : undefined;
    if (typeof name !== 'string' || name.trim() === '') {
        throw new Error('backlog: run `backlog_admin` with action "preflight" to verify the repository');
    }
    return name;
}
function failure(action, remedy, extra = {}) {
    return { ok: false, action, remedy, ...extra };
}
/** The read-only registry tool. */
export function buildConfigTool(seams) {
    return {
        name: 'backlog_config',
        description: 'Read and print the resolved backlog registry: the proposed job defaults merged with the machine-local .dsh/backlog.json, including the labels and the app setting names. It writes nothing.',
        parameters: {},
        output: JSON_OUTPUT,
        execute(_args, exec) {
            return Promise.resolve({ config: seams.readConfig(seams.resolveRoot(exec)) });
        },
    };
}
/** The checkout, preflight, bootstrap, and sync action. */
export function buildAdminTool(seams) {
    return {
        name: 'backlog_admin',
        description: 'Administer the backlog automation from the main checkout: "checkout" provisions the dedicated clean automation checkout; "preflight" checks every prerequisite and stops with one remedy; "bootstrap" creates the checkout, preflights it, and creates one task per enabled job plus exactly one monitor task; "sync" updates a changed cadence and deletes a disabled job task. It creates no task at install.',
        parameters: {
            action: {
                type: 'string',
                required: true,
                enum: ['checkout', 'preflight', 'bootstrap', 'sync'],
                description: 'Which admin action to run.',
            },
        },
        output: JSON_OUTPUT,
        async execute(args, exec) {
            const action = typeof args === 'object' &&
                args !== null &&
                typeof args.action === 'string'
                ? args.action
                : '';
            if (!['checkout', 'preflight', 'bootstrap', 'sync'].includes(action)) {
                throw new Error('backlog admin: action must be checkout, preflight, bootstrap, or sync');
            }
            const mainRoot = seams.resolveRoot(exec);
            const config = seams.readConfig(mainRoot);
            if (action === 'checkout') {
                const provisioned = await provisionAutomationCheckout({
                    mainRoot,
                    checkoutPath: config.checkoutPath,
                    git: seams.git,
                    ...(exec.signal === undefined ? {} : { signal: exec.signal }),
                });
                await ensureStateDirectory(provisioned.path);
                await copyRegistryToCheckout(mainRoot, provisioned.path);
                return { ok: true, action, checkout: provisioned.path, created: provisioned.created };
            }
            // Preflight is read-only: it never creates the checkout, copies or
            // deletes the registry, writes identity, or schedules a task.
            if (action === 'preflight') {
                const root = existsSync(config.checkoutPath) ? config.checkoutPath : mainRoot;
                const preflight = await runPreflight({
                    root,
                    config,
                    credentials: seams.credentials,
                    api: seams.api,
                    gh: seams.gh,
                    openspec: seams.openspec,
                    ...(seams.tools === undefined ? {} : { tools: seams.tools }),
                    ...(seams.skills === undefined ? {} : { skills: seams.skills }),
                    now: seams.now(),
                    ...(exec.signal === undefined ? {} : { signal: exec.signal }),
                });
                return preflight.ok
                    ? {
                        ok: true,
                        action,
                        repository: preflight.repository,
                        ownerLogin: preflight.ownerLogin,
                        appLogin: preflight.appLogin,
                    }
                    : failure(action, preflight.remedy);
            }
            const checkoutExists = existsSync(config.checkoutPath);
            if (action === 'sync' && !checkoutExists) {
                return failure(action, 'Run `backlog_admin` with action "bootstrap" first; no automation checkout exists');
            }
            let checkout = config.checkoutPath;
            if (!checkoutExists) {
                const provisioned = await provisionAutomationCheckout({
                    mainRoot,
                    checkoutPath: checkout,
                    git: seams.git,
                    ...(exec.signal === undefined ? {} : { signal: exec.signal }),
                });
                checkout = provisioned.path;
            }
            // Every bootstrap and sync validates the target before any state or
            // schedule change: the main checkout is never a job workspace.
            await validateAutomationCheckout({
                mainRoot,
                checkoutPath: checkout,
                git: seams.git,
                ...(exec.signal === undefined ? {} : { signal: exec.signal }),
            });
            const preflight = await runPreflight({
                root: checkout,
                config,
                credentials: seams.credentials,
                api: seams.api,
                gh: seams.gh,
                openspec: seams.openspec,
                ...(seams.tools === undefined ? {} : { tools: seams.tools }),
                ...(seams.skills === undefined ? {} : { skills: seams.skills }),
                now: seams.now(),
                ...(exec.signal === undefined ? {} : { signal: exec.signal }),
            });
            if (!preflight.ok)
                return failure(action, preflight.remedy, { checkout });
            await ensureStateDirectory(checkout);
            await copyRegistryToCheckout(mainRoot, checkout);
            const schedule = seams.schedule();
            if (schedule === undefined) {
                return failure(action, 'The Host schedule service is unavailable; start a session in the DSH Host', {
                    checkout,
                });
            }
            await writeIdentity(checkout, {
                appLogin: preflight.appLogin,
                ownerLogin: preflight.ownerLogin,
                monitorLogin: preflight.appLogin,
            });
            const actorSessionId = exec.agent
                ?.session?.id;
            const plan = await applyBacklogTasks({
                config,
                checkoutPath: checkout,
                registryRoot: mainRoot,
                schedule,
                ...(typeof actorSessionId === 'string' ? { actorSessionId } : {}),
                ...(exec.signal === undefined ? {} : { signal: exec.signal }),
            });
            return {
                ok: true,
                action,
                checkout,
                created: plan.created,
                updated: plan.updated,
                removed: plan.removed,
                blocked: plan.blocked,
                tasks: plan.tasks.map((task) => task.title),
                ...(plan.blocked.length === 0 ? {} : { remedy: OLD_RETRO_REMEDY }),
            };
        },
    };
}
/** The implementation claim action. */
export function buildClaimTool(seams) {
    return {
        name: 'backlog_claim',
        description: "Create, release, or read one implementation claim through the GitHub Create Reference API. The full ref refs/heads/automation/claim/<change> fails when it exists; the run id and lease are recorded before the create, the 201 response is read back, and release deletes the ref. The implementation lease ends with the run's last active or unresolved claim. A live claim is never replaced.",
        parameters: {
            action: {
                type: 'string',
                required: true,
                enum: ['create', 'release', 'read'],
                description: 'Claim operation.',
            },
            change: { type: 'string', required: true, description: 'OpenSpec change name.' },
            sha: {
                type: 'string',
                description: 'Full 40-character commit the claim ref points to (create).',
            },
            runId: { type: 'string', description: 'This run identity; required for create.' },
            ttlMinutes: {
                type: 'integer',
                description: 'Claim lease in minutes; defaults to 60.',
            },
        },
        output: JSON_OUTPUT,
        async execute(args, exec) {
            const record = (typeof args === 'object' && args !== null ? args : {});
            const action = typeof record.action === 'string' ? record.action : '';
            const change = typeof record.change === 'string' ? record.change : '';
            if (!['create', 'release', 'read'].includes(action)) {
                throw new Error('backlog claim: action must be create, release, or read');
            }
            const root = seams.resolveRoot(exec);
            const config = seams.readConfig(root);
            if (action === 'read') {
                const claim = await readClaimRecord(root, change);
                const active = await activeClaim(root, change, seams.now());
                return { action, change, claim: claim ?? null, active: active !== undefined };
            }
            const runId = typeof record.runId === 'string' ? record.runId.trim() : '';
            const sha = typeof record.sha === 'string' ? record.sha : '';
            if (runId === '') {
                throw new Error('backlog claim: create and release need a runId; a claim write belongs to the implementation run that holds the lease');
            }
            if (action === 'create' && sha === '') {
                throw new Error('backlog claim: create needs a full sha and a runId');
            }
            // A claim write is refused before any token or ref: the tracker must
            // have an adapter, and the writing run must own the implementation lease,
            // which serializes every claim write of this checkout.
            if (config.tracker !== 'github') {
                return {
                    ok: false,
                    action,
                    reason: 'tracker',
                    remedy: `Configure tracker "github" in .dsh/backlog.json; no adapter exists for "${config.tracker}"`,
                };
            }
            const minutes = typeof record.ttlMinutes === 'number' && record.ttlMinutes > 0 ? record.ttlMinutes : 60;
            const lease = await acquireLease({
                root,
                job: 'implementation',
                runId,
                ttlMs: minutes * 60_000,
                now: seams.now(),
            });
            if (!lease.acquired) {
                return {
                    ok: false,
                    action,
                    reason: 'lease',
                    remedy: `The implementation lease is held by run "${lease.lease.runId}"; wait for it to finish or expire`,
                };
            }
            try {
                const token = await appToken(seams, root, exec.signal);
                const repository = await repositoryOf(seams, root, config, token, exec.signal);
                if (action === 'release') {
                    // The release call is also the cleanup path for a claim whose run is
                    // gone: once the stale lease expired, this run acquires it and deletes
                    // the ref the crashed run left behind.
                    const released = await releaseClaim({
                        root,
                        repository,
                        change,
                        token,
                        api: seams.api,
                        runId,
                        now: seams.now(),
                        ...(exec.signal === undefined ? {} : { signal: exec.signal }),
                    });
                    if (released.released) {
                        await appendJournalEntry(root, {
                            kind: 'claim',
                            key: `${change}/${runId}`,
                            phase: 'released',
                            change,
                            runId,
                            data: { ref: claimRef(change) },
                        });
                    }
                    return { action, ...released };
                }
                const created = await createClaim({
                    root,
                    repository,
                    change,
                    sha,
                    runId,
                    ttlMs: minutes * 60_000,
                    token,
                    api: seams.api,
                    now: seams.now(),
                    ...(exec.signal === undefined ? {} : { signal: exec.signal }),
                });
                if (created.created) {
                    await appendJournalEntry(root, {
                        kind: 'claim',
                        key: `${change}/${runId}`,
                        phase: 'confirmed',
                        change,
                        runId,
                        data: {
                            ref: created.claim.ref,
                            sha: created.claim.sha,
                            expiresAt: created.claim.expiresAt,
                        },
                    });
                }
                return { action, ...created };
            }
            finally {
                // The lease covers the run's claims, not one call: a create that left
                // no claim must not block the next run, while a kept record (a failed
                // release or an unknown create outcome) keeps the lease.
                if (!(await holdsOpenClaim(root, runId, seams.now()))) {
                    await releaseLease(root, 'implementation', runId);
                }
            }
        },
    };
}
/** The one checkout lock for the proposal, implementation, and monitor. */
export function buildLockTool(seams) {
    /**
     * The Host process keeps renewing a lock acquired through the tool while the
     * session's protected operation runs between tool calls; release stops it.
     * The timer is unref'd, so a dead Host still lets the lease expire.
     */
    const held = new Map();
    const keyOf = (root, job, runId) => `${root}\u0000${job}\u0000${runId}`;
    return {
        name: 'backlog_lock',
        description: 'Acquire or release the one checkout lock over the automation checkout HEAD and index work for the proposal, implementation, or monitor session. After acquisition the current branch is checked and, when expectedRevision is given, the revision it names; a mismatch releases the lock. An expired lock is recovered. Release the lock before waiting for the owner. Lane worktrees never take this lock.',
        parameters: {
            action: {
                type: 'string',
                required: true,
                enum: ['acquire', 'release'],
                description: 'Lock operation.',
            },
            job: {
                type: 'string',
                required: true,
                enum: ['proposal', 'implementation', 'monitor'],
                description: 'Session that owns the lock.',
            },
            runId: { type: 'string', required: true, description: 'This run identity.' },
            expectedBranch: { type: 'string', description: 'Branch to expect after acquisition.' },
            expectedRevision: {
                type: 'string',
                description: 'Commit HEAD must name after acquisition; a checkout another session moved is refused and the lock released.',
            },
            ttlSeconds: { type: 'integer', description: 'Lock lease in seconds; defaults to 600.' },
            waitSeconds: {
                type: 'integer',
                description: 'How long to wait for a busy lock; defaults to 60.',
            },
        },
        output: JSON_OUTPUT,
        async execute(args, exec) {
            const record = (typeof args === 'object' && args !== null ? args : {});
            const action = typeof record.action === 'string' ? record.action : '';
            const job = typeof record.job === 'string' ? record.job : '';
            const runId = typeof record.runId === 'string' ? record.runId : '';
            if (action !== 'acquire' && action !== 'release') {
                throw new Error('backlog lock: action must be acquire or release');
            }
            if (!['proposal', 'implementation', 'monitor'].includes(job)) {
                throw new Error('backlog lock: job must be proposal, implementation, or monitor');
            }
            if (runId === '')
                throw new Error('backlog lock: a runId is required');
            const root = seams.resolveRoot(exec);
            if (action === 'release') {
                const key = keyOf(root, job, runId);
                held.get(key)?.();
                held.delete(key);
                const released = await releaseCheckoutLock(root, runId, job);
                return { action, released, lock: checkoutLockFile(root) };
            }
            const ttlSeconds = typeof record.ttlSeconds === 'number' && record.ttlSeconds > 0 ? record.ttlSeconds : 600;
            const waitSeconds = typeof record.waitSeconds === 'number' && record.waitSeconds >= 0 ? record.waitSeconds : 60;
            const ttlMs = ttlSeconds * 1000;
            const result = await acquireCheckoutLock({
                root,
                job,
                runId,
                git: seams.git,
                ttlMs,
                waitMs: waitSeconds * 1000,
                ...(typeof record.expectedBranch === 'string'
                    ? { expectedBranch: record.expectedBranch }
                    : {}),
                ...(typeof record.expectedRevision === 'string'
                    ? { expectedRevision: record.expectedRevision }
                    : {}),
                now: seams.now,
                ...(exec.signal === undefined ? {} : { signal: exec.signal }),
            });
            if (result.acquired) {
                // A cancellation that lands between the lock write and this return must
                // release the lock before any heartbeat renews it for an abandoned run.
                const signal = exec.signal;
                if (signal?.aborted) {
                    await releaseCheckoutLock(root, runId, job);
                    signal.throwIfAborted();
                }
                // Extend the lock on the tool's own path, where the protected operation
                // outlives this call; withCheckoutLock's heartbeat covers the other path.
                const key = keyOf(root, job, runId);
                held.get(key)?.();
                held.set(key, holdCheckoutLock(root, runId, job, ttlMs, seams.now, signal));
            }
            return { action, ...result };
        },
    };
}
