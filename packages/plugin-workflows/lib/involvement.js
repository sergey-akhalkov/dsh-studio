import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CHANGE_NAME } from './command-parse.js';
/**
 * Durable session involvement: the changes a session edited or created, kept
 * outside the run store so a restarted host can still evaluate an involvement
 * condition for the same session. A session may touch more than one change
 * before a turn closes, so the record is a set.
 */
export const SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/u;
export function involvementPath(workspace, session) {
    return join(workspace, '.dsh', 'workflows', 'involvement', `${session}.json`);
}
export async function readInvolvement(workspace, session) {
    return (await readInvolvementResult(workspace, session)) ?? [];
}
/**
 * The session's involved changes; undefined when the record exists but could not
 * be read, so a caller can retry instead of treating it as an empty record.
 */
export async function readInvolvementResult(workspace, session) {
    if (!SESSION_ID.test(session))
        return [];
    try {
        const value = JSON.parse(await readFile(involvementPath(workspace, session), 'utf8'));
        if (!Array.isArray(value.changes))
            return [];
        return [
            ...new Set(value.changes.filter((entry) => typeof entry === 'string' && CHANGE_NAME.test(entry))),
        ];
    }
    catch (error) {
        return error.code === 'ENOENT' ? [] : undefined;
    }
}
/**
 * One atomic write per record path, in call order: two concurrent starts of one
 * session would otherwise race the same destination rename on Windows.
 */
const pendingWrites = new Map();
export async function writeInvolvement(workspace, session, changes) {
    if (!SESSION_ID.test(session))
        return;
    const valid = [...new Set(changes.filter((entry) => CHANGE_NAME.test(entry)))];
    if (valid.length === 0)
        return;
    const path = involvementPath(workspace, session);
    const previous = pendingWrites.get(path) ?? Promise.resolve();
    const write = previous
        .catch(() => undefined)
        .then(async () => {
        await mkdir(dirname(path), { recursive: true });
        // A unique name per write: a shared temp name let the first rename consume
        // it and the second fail with ENOENT.
        const temporary = `${path}.${String(process.pid)}.${randomUUID()}.tmp`;
        try {
            await writeFile(temporary, `${JSON.stringify({ changes: valid, at: Date.now() }, null, 2)}\n`, 'utf8');
            await rename(temporary, path);
        }
        finally {
            await unlink(temporary).catch(() => undefined);
        }
    });
    pendingWrites.set(path, write);
    try {
        await write;
    }
    finally {
        if (pendingWrites.get(path) === write)
            pendingWrites.delete(path);
    }
}
/** Merge the involvement sources, distinguishing a failed read from an empty set. */
export function involvementSnapshot(tracked, stored, active) {
    const changes = new Set(tracked);
    if (stored !== undefined)
        for (const change of stored)
            changes.add(change);
    if (active !== undefined) {
        for (const change of [...changes])
            if (!active.has(change))
                changes.delete(change);
    }
    return { changes, complete: stored !== undefined && active !== undefined };
}
/** One serialized read-merge-write per record path, in call order. */
const pendingMerges = new Map();
/**
 * Merge changes into a session's persisted involvement record as one queued
 * read-merge-write. The batch start and the tool-result handler both write this
 * record; a writer that merged a stale read would otherwise replace a change
 * the other just persisted.
 */
export async function mergeInvolvement(workspace, session, changes, known = []) {
    if (!SESSION_ID.test(session)) {
        return { changes: [...new Set([...known, ...changes])], unreadable: false };
    }
    const path = involvementPath(workspace, session);
    const previous = pendingMerges.get(path) ?? Promise.resolve();
    const pending = previous
        .catch(() => undefined)
        .then(async () => {
        const stored = await readInvolvementResult(workspace, session);
        const merged = [...new Set([...known, ...(stored ?? []), ...changes])].filter((entry) => CHANGE_NAME.test(entry));
        // A failed read must not replace the persisted record with a partial set;
        // the caller retries instead.
        if (stored === undefined)
            return { changes: merged, unreadable: true };
        // Flush only when this call adds a change or the record is behind the
        // in-memory set; an unchanged record is not rewritten.
        if (changes.length > 0 || merged.length !== stored.length) {
            await writeInvolvement(workspace, session, merged);
        }
        return { changes: merged, unreadable: false };
    });
    pendingMerges.set(path, pending);
    return pending.finally(() => {
        if (pendingMerges.get(path) === pending)
            pendingMerges.delete(path);
    });
}
