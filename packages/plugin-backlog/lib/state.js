import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
/**
 * The run state under the automation checkout's git-ignored `.dsh/backlog/`:
 * one lease per job, the checkout lock, presentations, approvals, identities,
 * claims, publications, and run reports. Every write is atomic; a lease or lock
 * that expired is recovered, while persisted records are never silently reset.
 */
/** State directory of one checkout. */
export function stateDirectory(root) {
    return join(root, '.dsh', 'backlog');
}
function recordFile(root, kind, id) {
    return join(stateDirectory(root), kind, `${id}.json`);
}
/** Create the state directory and a self-ignoring `.dsh` marker; returns its path. */
export async function ensureStateDirectory(root) {
    const directory = stateDirectory(root);
    await mkdir(directory, { recursive: true });
    // shortcut: an existing `.dsh/.gitignore` is left as-is; a repository that
    // tracks files under `.dsh/` must ignore the backlog copy itself.
    try {
        await writeFile(join(root, '.dsh', '.gitignore'), '*\n', { flag: 'wx' });
    }
    catch (error) {
        if (error.code !== 'EEXIST')
            throw error;
    }
    return directory;
}
async function readJsonFile(file) {
    let text;
    try {
        text = await readFile(file, 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return undefined;
        throw error;
    }
    try {
        return JSON.parse(text);
    }
    catch {
        throw new Error(`backlog: the state file "${file}" is not valid JSON; inspect or remove it`);
    }
}
/** Write one state file atomically (temp file + rename). */
export async function writeJsonFile(file, value) {
    await mkdir(dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await rename(temporary, file);
}
/** Create one JSON file only when it does not exist; false when it already exists. */
async function createJsonFile(file, value) {
    await mkdir(dirname(file), { recursive: true });
    let handle;
    try {
        handle = await open(file, 'wx');
    }
    catch (error) {
        if (error.code === 'EEXIST')
            return false;
        throw error;
    }
    try {
        await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
    }
    finally {
        await handle.close();
    }
    return true;
}
/** Read an ephemeral lease/lock record; a corrupt one is treated as absent (recoverable). */
async function readEphemeral(file) {
    try {
        return await readJsonFile(file);
    }
    catch {
        return undefined;
    }
}
/** How long one read-check-write state operation waits for another process. */
const STATE_LOCK_TIMEOUT_MS = 10_000;
/** A guard left by a dead process is dropped after this long. */
const STATE_LOCK_STALE_MS = 5_000;
/** A recovery guard left by a dead process is dropped after this longer bound. */
const RECOVERY_STALE_MS = 30_000;
/** A publication guard covers tracker calls, so its owner is presumed alive this long. */
const PUBLICATION_LOCK_STALE_MS = 15 * 60_000;
function sleepFor(ms) {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}
/** The token and age of one guard file, or undefined when it is gone. */
async function readGuard(guard) {
    let token;
    try {
        token = (await readFile(guard, 'utf8')).trim();
    }
    catch {
        return undefined;
    }
    let mtimeMs;
    try {
        mtimeMs = (await stat(guard)).mtimeMs;
    }
    catch {
        return undefined;
    }
    return { token, ageMs: Date.now() - mtimeMs };
}
/** Create one guard with an owner token; false when another run already owns it. */
async function createGuard(guard, token) {
    await mkdir(dirname(guard), { recursive: true });
    let handle;
    try {
        handle = await open(guard, 'wx');
    }
    catch (error) {
        if (error.code === 'EEXIST')
            return false;
        throw error;
    }
    try {
        await handle.writeFile(token, 'utf8');
    }
    finally {
        await handle.close();
    }
    return true;
}
/** Remove a guard only while it still carries the token the caller created. */
async function removeOwnGuard(guard, token) {
    const current = await readGuard(guard);
    if (current === undefined || current.token !== token)
        return;
    await unlink(guard).catch((error) => {
        if (error.code !== 'ENOENT')
            throw error;
    });
}
/**
 * Delete one stale guard instance. The caller holds the recovery guard, so no
 * other recovery deletes it at the same time, and a guard that another run
 * installed between the observation and this call is left untouched.
 */
async function removeStaleGuard(guard, observed, staleMs = STATE_LOCK_STALE_MS) {
    const current = await readGuard(guard);
    if (current === undefined)
        return;
    if (current.token !== observed.token)
        return;
    if (current.ageMs <= staleMs)
        return;
    await unlink(guard).catch((error) => {
        if (error.code !== 'ENOENT')
            throw error;
    });
}
/**
 * Run one read-check-write state operation exclusively. The guard file is
 * created with `wx`, so two runs can never both recover the same lease or
 * checkout lock. Recovering a stale guard is itself exclusive through a
 * recovery guard, and it re-checks the exact instance it removes; the release
 * removes only the guard instance this operation created. A long operation
 * passes a longer stale bound so its live guard is never recovered as dead.
 */
async function withStateLock(file, action, options = {}) {
    const staleMs = options.staleMs ?? STATE_LOCK_STALE_MS;
    const guard = `${file}.guard`;
    const recovery = `${guard}.recovery`;
    const token = `${process.pid}-${randomUUID()}`;
    await mkdir(dirname(guard), { recursive: true });
    const deadline = Date.now() + STATE_LOCK_TIMEOUT_MS;
    for (;;) {
        if (await createGuard(guard, token))
            break;
        const observed = await readGuard(guard);
        if (observed === undefined) {
            // The guard disappeared between the open and the read: retry at once.
            continue;
        }
        if (observed.ageMs > staleMs) {
            if (await createGuard(recovery, token)) {
                try {
                    await removeStaleGuard(guard, observed, staleMs);
                }
                finally {
                    await removeOwnGuard(recovery, token);
                }
                continue;
            }
            // shortcut: a recovery guard is held across two file operations only;
            // a dead one is dropped after a much longer bound with an instance check.
            const recoverer = await readGuard(recovery);
            if (recoverer !== undefined)
                await removeStaleGuard(recovery, recoverer, RECOVERY_STALE_MS);
        }
        if (Date.now() >= deadline) {
            throw new Error(`backlog: the state operation on "${file}" stayed busy; remove "${guard}" if no run is active`);
        }
        await sleepFor(5);
    }
    try {
        return await action();
    }
    finally {
        await removeOwnGuard(guard, token);
    }
}
/** The lease path of one job. */
export function leaseFile(root, job) {
    return recordFile(root, 'leases', job);
}
/** Acquire or refresh one job lease; a live lease of another run is refused. */
export async function acquireLease(input) {
    const now = input.now ?? Date.now();
    const file = leaseFile(input.root, input.job);
    const lease = {
        job: input.job,
        runId: input.runId,
        checkout: input.root,
        acquiredAt: now,
        expiresAt: now + input.ttlMs,
    };
    // The first writer wins. Under the one exclusive operation, a run that lost
    // the create re-reads the winner's record, so two simultaneous starts of an
    // expired lease can never both acquire it.
    return withStateLock(file, async () => {
        if (await createJsonFile(file, lease))
            return { acquired: true, lease };
        const existing = await readEphemeral(file);
        if (existing !== undefined && existing.runId !== input.runId && existing.expiresAt > now) {
            return { acquired: false, lease: existing };
        }
        await writeJsonFile(file, lease);
        return { acquired: true, lease };
    });
}
/** Release one job lease when this run owns it. */
export async function releaseLease(root, job, runId) {
    const file = leaseFile(root, job);
    return withStateLock(file, async () => {
        const lease = await readEphemeral(file);
        if (lease === undefined || lease.runId !== runId)
            return false;
        await unlink(file);
        return true;
    });
}
/** Read a job lease and whether it is still live. */
export async function readLease(root, job, now = Date.now()) {
    const lease = await readEphemeral(leaseFile(root, job));
    if (lease === undefined)
        return undefined;
    return { active: lease.expiresAt > now, lease };
}
/** The one checkout lock file. */
export function checkoutLockFile(root) {
    return join(stateDirectory(root), 'checkout.lock');
}
/** The current checkout lock record, when one exists; a corrupt record reads as absent. */
export function readCheckoutLock(root) {
    return readEphemeral(checkoutLockFile(root));
}
const defaultSleep = (ms) => new Promise((resolve) => {
    setTimeout(resolve, ms);
});
async function branchOf(request) {
    const result = await request.git.run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: request.root,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
    if (result.exitCode !== 0) {
        throw new Error(`backlog: cannot read the automation checkout branch (exit ${String(result.exitCode)}): ${result.stderr.trim().slice(0, 300)}`);
    }
    return result.stdout.trim();
}
async function tryAcquireLock(request, now) {
    const file = checkoutLockFile(request.root);
    const lock = {
        job: request.job,
        runId: request.runId,
        checkout: request.root,
        acquiredAt: now,
        expiresAt: now + request.ttlMs,
        pid: process.pid,
    };
    return withStateLock(file, async () => {
        if (await createJsonFile(file, lock))
            return { created: true };
        // Re-read inside the exclusive operation: the lock another run installed
        // after our first check is live, so its owner is never replaced.
        const existing = await readEphemeral(file);
        if (existing !== undefined && existing.expiresAt > now) {
            return { created: false, holder: existing };
        }
        // An expired (or unreadable ephemeral) holder is gone by contract.
        await writeJsonFile(file, lock);
        return { created: true };
    });
}
/**
 * Acquire the one checkout lock, then read the branch it protects. A waiting
 * caller polls until its window ends; a branch mismatch releases the lock
 * instead of letting a job write on the wrong branch. The lock is advisory: it
 * covers HEAD and index work, and lane worktrees never take it.
 */
export async function acquireCheckoutLock(request) {
    const now = request.now ?? Date.now;
    const sleep = request.sleep ?? defaultSleep;
    const pollMs = request.pollMs ?? 500;
    const deadline = now() + request.waitMs;
    for (;;) {
        request.signal?.throwIfAborted();
        const attempt = await tryAcquireLock(request, now());
        if (attempt.created) {
            const branch = await branchOf(request).catch(async (error) => {
                await releaseCheckoutLock(request.root, request.runId);
                throw error;
            });
            if (request.expectedBranch !== undefined && branch !== request.expectedBranch) {
                await releaseCheckoutLock(request.root, request.runId);
                return { acquired: false, reason: 'branch', expected: request.expectedBranch, branch };
            }
            const lock = await readEphemeral(checkoutLockFile(request.root));
            if (lock === undefined || lock.runId !== request.runId) {
                // Our lock expired and another run recovered it while the branch was
                // read; this caller must not proceed as an owner.
                return {
                    acquired: false,
                    reason: 'busy',
                    ...(lock === undefined ? {} : { holder: lock }),
                };
            }
            return { acquired: true, branch, lock };
        }
        const remaining = deadline - now();
        if (remaining <= 0) {
            return {
                acquired: false,
                reason: 'busy',
                ...(attempt.holder === undefined ? {} : { holder: attempt.holder }),
            };
        }
        await sleep(Math.min(pollMs, remaining));
    }
}
/** Extend a held checkout lock; false when this run no longer owns it. */
export async function renewCheckoutLock(root, runId, ttlMs, now = Date.now()) {
    const file = checkoutLockFile(root);
    return withStateLock(file, async () => {
        const lock = await readEphemeral(file);
        if (lock === undefined || lock.runId !== runId)
            return false;
        await writeJsonFile(file, { ...lock, expiresAt: now + ttlMs });
        return true;
    });
}
/** Release the checkout lock when this run owns it. */
export async function releaseCheckoutLock(root, runId) {
    const file = checkoutLockFile(root);
    return withStateLock(file, async () => {
        const lock = await readEphemeral(file);
        if (lock === undefined || lock.runId !== runId)
            return false;
        await unlink(file);
        return true;
    });
}
/**
 * Renew a held checkout lock until the protected operation ends. A run that
 * lost the lock stops renewing, and a cancelled run stops at once; the timer
 * never keeps the process alive, so a crashed owner still leaves an expiring
 * lock.
 */
export function holdCheckoutLock(root, runId, ttlMs, now = Date.now, signal) {
    const heartbeat = setInterval(() => {
        void renewCheckoutLock(root, runId, ttlMs, now())
            .then((owned) => {
            if (!owned)
                clearInterval(heartbeat);
        })
            .catch(() => undefined);
    }, Math.max(25, Math.floor(ttlMs / 3)));
    heartbeat.unref();
    const stop = () => {
        clearInterval(heartbeat);
        signal?.removeEventListener('abort', stop);
    };
    signal?.addEventListener('abort', stop, { once: true });
    return stop;
}
/** Run one HEAD/index action while holding the checkout lock and always release it. */
export async function withCheckoutLock(request, action) {
    const result = await acquireCheckoutLock(request);
    if (!result.acquired) {
        return result.reason === 'branch'
            ? { acquired: false, reason: 'branch', expected: result.expected, branch: result.branch }
            : {
                acquired: false,
                reason: 'busy',
                ...(result.holder === undefined ? {} : { holder: result.holder }),
            };
    }
    // Extend the lease for the whole action: a running owner keeps the lock past
    // its ttl, while a crashed owner's lease still expires and is recovered.
    const now = request.now ?? Date.now;
    const stopHeartbeat = holdCheckoutLock(request.root, request.runId, request.ttlMs, now);
    try {
        return { acquired: true, value: await action(result.branch, result.lock) };
    }
    finally {
        stopHeartbeat();
        await releaseCheckoutLock(request.root, request.runId);
    }
}
/** Store the head a monitor presented to the owner. */
export async function writePresentation(root, pullRequest, record) {
    await writeJsonFile(recordFile(root, 'presentations', String(pullRequest)), record);
}
export function readPresentation(root, pullRequest) {
    return readJsonFile(recordFile(root, 'presentations', String(pullRequest)));
}
/** Store the owner's accepted review for one pull request. */
export async function writeApproval(root, pullRequest, record) {
    await writeJsonFile(recordFile(root, 'approvals', String(pullRequest)), record);
}
export function readApproval(root, pullRequest) {
    return readJsonFile(recordFile(root, 'approvals', String(pullRequest)));
}
export function readMonitorRecord(root, pullRequest) {
    return readJsonFile(recordFile(root, 'monitor', String(pullRequest)));
}
export function writeMonitorRecord(root, pullRequest, record) {
    return writeJsonFile(recordFile(root, 'monitor', String(pullRequest)), record);
}
/** The one selection record; the checkout lock serializes proposal runs. */
export function selectionFile(root) {
    return join(stateDirectory(root), 'proposal-selection.json');
}
export function readSelection(root) {
    return readJsonFile(selectionFile(root));
}
export async function writeSelection(root, record) {
    await writeJsonFile(selectionFile(root), record);
}
/**
 * The cap record of one run. A later run's selection and the one selection
 * file never erase it, so a repeated select or open still answers to what this
 * run already published.
 */
export function proposalRunFile(root, runId) {
    return recordFile(root, 'proposal-runs', createHash('sha256').update(runId).digest('hex'));
}
export async function readProposalRun(root, runId) {
    const record = await readJsonFile(proposalRunFile(root, runId));
    return record?.runId === runId ? record : undefined;
}
export async function writeProposalRun(root, record) {
    await writeJsonFile(proposalRunFile(root, record.runId), record);
}
/** Store the identities the approval filter and read-back compare. */
export async function writeIdentity(root, record) {
    await writeJsonFile(join(stateDirectory(root), 'identity.json'), record);
}
export function readIdentity(root) {
    return readJsonFile(join(stateDirectory(root), 'identity.json'));
}
/** The persisted task binding of the main checkout that ran bootstrap or sync. */
export function taskBindingFile(root) {
    return join(stateDirectory(root), 'tasks.json');
}
export function readTaskBinding(root) {
    return readJsonFile(taskBindingFile(root));
}
export async function writeTaskBinding(root, binding) {
    await writeJsonFile(taskBindingFile(root), binding);
}
/** Store one batch journal entry. */
export async function writeBatch(root, record) {
    await writeJsonFile(recordFile(root, 'batches', record.id), record);
}
export function readBatch(root, id) {
    return readJsonFile(recordFile(root, 'batches', id));
}
/** Record a claim before its Create Reference call. */
export async function writeClaimRecord(root, record) {
    await writeJsonFile(recordFile(root, 'claims', record.change), record);
}
export function readClaimRecord(root, change) {
    return readJsonFile(recordFile(root, 'claims', change));
}
/** Every persisted claim record, for the read-only owner board. */
export async function listClaimRecords(root) {
    let names;
    try {
        names = await readdir(join(stateDirectory(root), 'claims'));
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return [];
        throw error;
    }
    const records = [];
    for (const name of names) {
        if (!name.endsWith('.json'))
            continue;
        const record = await readJsonFile(join(stateDirectory(root), 'claims', name));
        if (record !== undefined)
            records.push(record);
    }
    return records;
}
/** Remove a released claim record. */
export async function clearClaimRecord(root, change) {
    await unlink(recordFile(root, 'claims', change)).catch((error) => {
        if (error.code !== 'ENOENT')
            throw error;
    });
}
const EMPTY_PUBLICATION = { findings: {}, runs: {} };
/** The one publication record file of a job; also the state lock that serializes its writes. */
export function publicationFile(root, job) {
    return recordFile(root, 'publications', job);
}
export function readPublication(root, job) {
    return readJsonFile(publicationFile(root, job));
}
/**
 * Run one job's publication exclusively: from reading its record through
 * confirming the tracker write and saving the result, no second publication of
 * the same job can read or overwrite the record in between.
 */
export function withPublicationLock(root, job, action) {
    // A publication holds the record across its tracker reads and writes, so its
    // live guard must outlive a slow command and never be recovered as dead.
    // shortcut: a crashed publisher blocks its job for this bound; upgrade to a
    // guard heartbeat if a run can legitimately outlive it.
    return withStateLock(publicationFile(root, job), action, {
        staleMs: PUBLICATION_LOCK_STALE_MS,
    });
}
/** Update one job's publication record atomically. */
export async function writePublication(root, job, record) {
    await writeJsonFile(publicationFile(root, job), record);
}
export function emptyPublication() {
    return { findings: { ...EMPTY_PUBLICATION.findings }, runs: { ...EMPTY_PUBLICATION.runs } };
}
/** Store one job run report. */
export async function writeRunReport(root, report) {
    await writeJsonFile(recordFile(root, 'runs', report.runId), report);
}
export function readRunReport(root, runId) {
    return readJsonFile(recordFile(root, 'runs', runId));
}
