import { randomUUID } from 'node:crypto';
import { clearClaimRecord, listClaimRecords, readClaimRecord, writeClaimRecord, } from './state.js';
/**
 * The cross-run implementation claim. The full ref
 * `refs/heads/automation/claim/<change>` is created through the GitHub Create
 * Reference API, which fails when the ref exists, so two runs cannot both own
 * one change. The lease is recorded before the create; a crashed lease expires
 * and the next run deletes the stale ref.
 */
/** The full ref prefix one change claim uses. */
export const CLAIM_REF_PREFIX = 'refs/heads/automation/claim/';
const CHANGE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const REPOSITORY = /^[^/\s]+\/[^/\s]+$/u;
const COMMIT = /^[0-9a-f]{40}$/u;
/** The full claim ref of one change. */
export function claimRef(change) {
    return `${CLAIM_REF_PREFIX}${change}`;
}
function refsPath(repository) {
    return `/repos/${repository}/git/refs`;
}
function deletePath(repository, change) {
    return `/repos/${repository}/git/refs/heads/automation/claim/${encodeURIComponent(change)}`;
}
function refPath(repository, change) {
    return `/repos/${repository}/git/ref/heads/automation/claim/${encodeURIComponent(change)}`;
}
function validate(repository, change, sha) {
    if (!REPOSITORY.test(repository))
        throw new Error('backlog: the repository must be "owner/name"');
    if (!CHANGE.test(change))
        throw new Error(`backlog: "${change}" is not a change name`);
    if (!COMMIT.test(sha))
        throw new Error('backlog: a claim needs a full 40-character commit sha');
}
async function deleteRef(input, change) {
    const response = await input.api.request({
        method: 'DELETE',
        path: deletePath(input.repository, change),
        token: input.token,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    return response.status;
}
async function clearOwnClaim(root, change, runId, attempt) {
    await clearClaimRecord(root, change, runId, attempt);
}
/** Read the existing claim ref; 404 means the ref is absent. */
export async function readClaimRef(input) {
    const response = await input.api.request({
        method: 'GET',
        path: refPath(input.repository, input.change),
        token: input.token,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    return {
        status: response.status,
        ...(typeof response.data.ref === 'string' ? { ref: response.data.ref } : {}),
        ...(typeof response.data.object?.sha === 'string' ? { sha: response.data.object.sha } : {}),
    };
}
/**
 * Create or take over a change claim. A live claim is refused untouched; a
 * same-run claim whose Create Reference response was lost is compared with the
 * existing ref before anything is re-created, so a crashed response can never
 * orphan the ref or delete the record. An expired claim releases its stale ref
 * first, then records the new run and lease before the Create Reference call.
 */
export async function createClaim(input) {
    validate(input.repository, input.change, input.sha);
    const now = input.now ?? Date.now();
    const existing = await readClaimRecord(input.root, input.change);
    if (existing !== undefined &&
        existing.runId === input.runId &&
        existing.refSha !== undefined &&
        existing.expiresAt > now) {
        return { created: true, claim: existing };
    }
    // A live claim of another run is never overwritten, not even while its own
    // Create Reference outcome is still unknown: the ref must be resolved by its
    // owner or after its lease expires.
    if (existing !== undefined && existing.runId !== input.runId && existing.expiresAt > now) {
        return { created: false, reason: 'claimed', claim: existing };
    }
    const unresolved = existing !== undefined && existing.runId === input.runId && existing.refSha === undefined;
    let pendingRetry;
    if (unresolved && existing.expiresAt > now) {
        if (existing.sha !== input.sha) {
            throw new Error(`backlog: the pending claim of "${input.change}" records commit ${existing.sha}, not ${input.sha}; release it or wait for the lease to expire`);
        }
        // The lease is still ours but the response was lost: the ref may already
        // exist. Compare it with the record before re-creating, and keep the record
        // whenever the outcome is not known.
        const remote = await readClaimRef(input);
        if (remote.status === 200) {
            if (remote.ref === claimRef(input.change) && remote.sha === input.sha) {
                const claim = { ...existing, refSha: input.sha };
                await writeClaimRecord(input.root, claim);
                return { created: true, claim };
            }
            await clearOwnClaim(input.root, input.change, input.runId, existing.attempt);
            return { created: false, reason: 'ref-exists', status: 200 };
        }
        if (remote.status !== 404) {
            throw new Error(`backlog: the claim ref "${claimRef(input.change)}" could not be read (HTTP ${String(remote.status)}); the recorded claim is kept`);
        }
        // The ref was absent a moment ago, so the first create may still complete
        // after this retry; a conflict on it must not discard the record.
        pendingRetry = existing;
    }
    if (existing !== undefined && existing.expiresAt <= now) {
        const status = await deleteRef(input, input.change);
        if (status !== 204 && status !== 404) {
            throw new Error(`backlog: the expired claim ref "${claimRef(input.change)}" could not be deleted (HTTP ${String(status)})`);
        }
    }
    const pending = {
        change: input.change,
        ref: claimRef(input.change),
        sha: input.sha,
        runId: input.runId,
        attempt: randomUUID(),
        acquiredAt: now,
        expiresAt: now + input.ttlMs,
    };
    // The lease is the local authority: it exists before the remote create.
    await writeClaimRecord(input.root, pending);
    const response = await input.api.request({
        method: 'POST',
        path: refsPath(input.repository),
        token: input.token,
        body: { ref: pending.ref, sha: input.sha },
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if (response.status === 201) {
        const readBack = {
            ref: response.data.ref,
            sha: response.data.object?.sha,
        };
        if (readBack.ref !== pending.ref || readBack.sha !== input.sha) {
            await clearOwnClaim(input.root, input.change, input.runId, pending.attempt);
            throw new Error(`backlog: the Create Reference response for "${pending.ref}" did not read back the requested ref and commit`);
        }
        const claim = { ...pending, refSha: input.sha };
        await writeClaimRecord(input.root, claim);
        return { created: true, claim };
    }
    if (response.status === 422 || response.status === 409) {
        // A retry whose first response was lost can conflict with the ref that
        // create itself made: compare it again and keep the record while the
        // outcome is unknown, so a later release can delete the ref it owns.
        if (pendingRetry !== undefined) {
            const remote = await readClaimRef(input);
            if (remote.status === 200 &&
                remote.ref === claimRef(input.change) &&
                remote.sha === input.sha) {
                const claim = { ...pendingRetry, refSha: input.sha };
                await writeClaimRecord(input.root, claim);
                return { created: true, claim };
            }
            if (remote.status !== 200 && remote.status !== 404) {
                throw new Error(`backlog: the claim ref "${claimRef(input.change)}" could not be read (HTTP ${String(remote.status)}); the recorded claim is kept`);
            }
            if (remote.status === 200) {
                // Another run's ref answered: this run never made it.
                await clearOwnClaim(input.root, input.change, input.runId, pending.attempt);
                return { created: false, reason: 'ref-exists', status: response.status };
            }
            return { created: false, reason: 'ref-exists', status: response.status };
        }
        // Another run won the ref; never overwrite its record with ours.
        await clearOwnClaim(input.root, input.change, input.runId, pending.attempt);
        return { created: false, reason: 'ref-exists', status: response.status };
    }
    await clearOwnClaim(input.root, input.change, input.runId, pending.attempt);
    throw new Error(`backlog: the claim ref "${pending.ref}" could not be created (HTTP ${String(response.status)}); check the app contents write permission`);
}
/**
 * Release a claim by deleting its ref; a live claim is released only by its
 * owner run, and a late release of an earlier attempt never clears a newer one.
 */
export async function releaseClaim(input) {
    if (!REPOSITORY.test(input.repository))
        throw new Error('backlog: the repository must be "owner/name"');
    if (!CHANGE.test(input.change))
        throw new Error(`backlog: "${input.change}" is not a change name`);
    const record = await readClaimRecord(input.root, input.change);
    if (record === undefined)
        return { released: false, reason: 'absent' };
    const now = input.now ?? Date.now();
    if (input.attempt !== undefined && record.attempt !== input.attempt) {
        return { released: false, reason: 'not-owner' };
    }
    if (record.expiresAt > now && record.runId !== input.runId) {
        return { released: false, reason: 'not-owner' };
    }
    if (input.confirmHandoff !== undefined && !(await input.confirmHandoff())) {
        return { released: false, reason: 'unconfirmed' };
    }
    const status = await deleteRef(input, input.change);
    if (status !== 204 && status !== 404) {
        throw new Error(`backlog: the claim ref "${claimRef(input.change)}" could not be deleted (HTTP ${String(status)})`);
    }
    await clearClaimRecord(input.root, input.change, record.runId, record.attempt);
    return { released: true };
}
/**
 * Renew one live, confirmed claim owned by the run. An expired or unresolved
 * claim is never revived; the owner must reconcile it instead.
 */
export async function renewClaim(input) {
    const now = input.now ?? Date.now();
    const record = await readClaimRecord(input.root, input.change);
    if (record === undefined)
        return { renewed: false, reason: 'absent' };
    if (record.runId !== input.runId ||
        (input.attempt !== undefined && record.attempt !== input.attempt)) {
        return { renewed: false, reason: 'not-owner', claim: record };
    }
    if (record.expiresAt <= now)
        return { renewed: false, reason: 'expired', claim: record };
    if (record.refSha === undefined)
        return { renewed: false, reason: 'unresolved', claim: record };
    const claim = {
        ...record,
        acquiredAt: record.acquiredAt,
        expiresAt: Math.max(record.expiresAt, now + input.ttlMs),
    };
    await writeClaimRecord(input.root, claim);
    return { renewed: true, claim };
}
/**
 * Whether the run still owns an active or unresolved claim in this checkout.
 * The implementation lease ends with its last claim, not with any single write.
 */
export async function holdsOpenClaim(root, runId, now = Date.now) {
    const records = await listClaimRecords(root);
    return records.some((record) => record.runId === runId && (record.refSha === undefined || record.expiresAt > now()));
}
/** The live, created claim of one change, if any. */
export async function activeClaim(root, change, now = Date.now) {
    const record = await readClaimRecord(root, change);
    if (record === undefined || record.refSha === undefined || record.expiresAt <= now())
        return undefined;
    return record;
}
