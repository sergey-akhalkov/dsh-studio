import { readFileSync } from 'node:fs';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
/**
 * Durable pending exceptional-publication rollback data. An entry names the
 * portable approvals one unfinished publication may create or replace; until
 * the new local verdict commits or rollback completes, those approvals are not
 * accepted evidence. A missing file means no pending publication; an unreadable
 * or malformed file fails closed.
 */
export const PENDING_PUBLICATION_FILE = '.dsh/workflows/pending-publications.json';
export const PENDING_PUBLICATION_VERSION = 1;
const CHANGE_SEGMENT = /^openspec\/changes\/([A-Za-z0-9._-]+)\/reviews\/[0-9a-f]{16}\.json$/u;
/** The change name one portable approval path belongs to, active or archived. */
export function portableApprovalChangeOf(path) {
    const normalized = path.replaceAll('\\', '/');
    const archived = /^openspec\/changes\/archive\/[^/]+\/reviews\/[0-9a-f]{16}\.json$/u.test(normalized);
    if (archived) {
        const directory = normalized.split('/')[3] ?? '';
        return directory.replace(/^\d{4}-\d{2}-\d{2}-/, '');
    }
    return CHANGE_SEGMENT.exec(normalized)?.[1];
}
/** Parse the durable publication journal text; any shape fault is malformed. */
export function parsePendingPublications(raw) {
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch (error) {
        return {
            kind: 'malformed',
            error: `pending publication journal is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        };
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return { kind: 'malformed', error: 'pending publication journal must be an object' };
    }
    const file = parsed;
    if (file.v !== PENDING_PUBLICATION_VERSION || !Array.isArray(file.publications)) {
        return {
            kind: 'malformed',
            error: `pending publication journal needs v ${String(PENDING_PUBLICATION_VERSION)} and a publications array`,
        };
    }
    const publications = [];
    for (const candidate of file.publications) {
        if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) {
            return { kind: 'malformed', error: 'pending publication entry must be an object' };
        }
        const entry = candidate;
        if (typeof entry.change !== 'string' ||
            entry.change === '' ||
            typeof entry.runId !== 'string' ||
            entry.runId === '' ||
            !Array.isArray(entry.paths)) {
            return {
                kind: 'malformed',
                error: 'pending publication entry needs change, runId, and paths',
            };
        }
        const paths = [];
        for (const rawPath of entry.paths) {
            if (typeof rawPath !== 'object' || rawPath === null || Array.isArray(rawPath)) {
                return { kind: 'malformed', error: 'pending publication path must be an object' };
            }
            const pathEntry = rawPath;
            if (typeof pathEntry.path !== 'string' ||
                portableApprovalChangeOf(pathEntry.path) === undefined ||
                pathEntry.path.replaceAll('\\', '/').split('/').includes('..')) {
                return {
                    kind: 'malformed',
                    error: 'pending publication path is not a portable approval path',
                };
            }
            if (pathEntry.prior !== undefined && typeof pathEntry.prior !== 'string') {
                return { kind: 'malformed', error: 'pending publication prior bytes must be a string' };
            }
            paths.push({
                path: pathEntry.path.replaceAll('\\', '/'),
                ...(pathEntry.prior === undefined ? {} : { prior: pathEntry.prior }),
            });
        }
        if ((entry.recordPath !== undefined && typeof entry.recordPath !== 'string') ||
            (entry.approvalTime !== undefined && typeof entry.approvalTime !== 'string')) {
            return {
                kind: 'malformed',
                error: 'pending publication recordPath and approvalTime must be strings',
            };
        }
        publications.push({
            change: entry.change,
            runId: entry.runId,
            paths,
            ...(entry.recordPath === undefined ? {} : { recordPath: entry.recordPath }),
            ...(entry.approvalTime === undefined ? {} : { approvalTime: entry.approvalTime }),
        });
    }
    return { kind: 'ok', publications };
}
/** Read the pending publication journal of a workspace root. */
export function readPendingPublications(workspace) {
    let raw;
    try {
        raw = readFileSync(join(workspace, PENDING_PUBLICATION_FILE), 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return { kind: 'none' };
        return {
            kind: 'malformed',
            error: `pending publication journal is unreadable: ${error instanceof Error ? error.message : String(error)}`,
        };
    }
    return parsePendingPublications(raw);
}
/** The portable approval paths a pending publication withholds for one change. */
export function pendingApprovalPathsOf(read, change) {
    const paths = new Set();
    if (read.kind !== 'ok')
        return paths;
    for (const publication of read.publications) {
        if (publication.change !== change)
            continue;
        for (const entry of publication.paths)
            paths.add(entry.path);
    }
    return paths;
}
/**
 * Whether pending exceptional-publication rollback data blocks an approval
 * boundary (completion, readiness, managed merge, archive). A missing journal
 * never blocks; a malformed/unreadable journal fails closed; a publication
 * entry blocks its change (or every change when no change is named).
 */
export function pendingRollbackBlocks(workspace, change) {
    const read = readPendingPublications(workspace);
    if (read.kind === 'malformed') {
        return {
            ok: false,
            reason: `pending exceptional-publication rollback data is unreadable: ${read.error}`,
        };
    }
    if (read.kind === 'ok' &&
        read.publications.some((entry) => change === undefined || entry.change === change)) {
        return {
            ok: false,
            reason: change === undefined
                ? 'an exceptional publication rollback is pending'
                : `an exceptional publication rollback is pending for change "${change}"`,
        };
    }
    return { ok: true };
}
/**
 * Whether a staged approval path is covered by a pending publication of its
 * change. An archived staged path maps to the undated change name, because the
 * pending journal was written before the archive move.
 */
export function stagedApprovalPending(read, stagedPath) {
    if (read.kind !== 'ok')
        return false;
    const normalized = stagedPath.replaceAll('\\', '/');
    const change = portableApprovalChangeOf(normalized);
    if (change === undefined)
        return false;
    const taskFile = normalized.slice(normalized.lastIndexOf('/') + 1);
    for (const publication of read.publications) {
        if (publication.change !== change)
            continue;
        for (const entry of publication.paths) {
            if (entry.path === normalized)
                return true;
            if (entry.path.slice(entry.path.lastIndexOf('/') + 1) === taskFile) {
                const entryChange = portableApprovalChangeOf(entry.path);
                if (entryChange === change)
                    return true;
            }
        }
    }
    return false;
}
/** Serialize one workspace's pending publications. */
function journalText(publications) {
    return `${JSON.stringify({ v: PENDING_PUBLICATION_VERSION, publications }, null, 2)}\n`;
}
async function writeJournal(workspace, publications) {
    const target = join(workspace, PENDING_PUBLICATION_FILE);
    if (publications.length === 0) {
        await unlink(target).catch(() => undefined);
        return;
    }
    await mkdir(dirname(target), { recursive: true });
    const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporary, journalText(publications), 'utf8');
    await rename(temporary, target);
}
const journalLocks = new Map();
/** Serialize journal read-modify-write mutations for one workspace. */
export async function withPendingPublicationJournalLock(workspace, action) {
    const previous = journalLocks.get(workspace) ?? Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
        release = resolve;
    });
    const tail = previous.catch(() => undefined).then(() => gate);
    journalLocks.set(workspace, tail);
    await previous.catch(() => undefined);
    try {
        return await action();
    }
    finally {
        release();
        if (journalLocks.get(workspace) === tail)
            journalLocks.delete(workspace);
    }
}
/**
 * Persist durable rollback data for one unfinished exceptional publication
 * before its first portable approval write. A malformed existing journal is
 * never overwritten: the caller fails closed and keeps the prior verdict.
 */
export async function beginPendingPublication(workspace, publication) {
    await withPendingPublicationJournalLock(workspace, async () => {
        const current = readPendingPublications(workspace);
        if (current.kind === 'malformed')
            throw new Error(current.error);
        const existing = current.kind === 'ok' ? current.publications : [];
        const publications = [
            ...existing.filter((entry) => !(entry.change === publication.change && entry.runId === publication.runId)),
            publication,
        ];
        await writeJournal(workspace, publications);
    });
}
/** Clear one publication's journal entry after its local verdict commit or rollback. */
export async function settlePendingPublication(workspace, change, runId) {
    await withPendingPublicationJournalLock(workspace, async () => {
        const current = readPendingPublications(workspace);
        if (current.kind !== 'ok')
            return;
        const publications = current.publications.filter((entry) => !(entry.change === change && entry.runId === runId));
        if (publications.length === current.publications.length)
            return;
        await writeJournal(workspace, publications);
    });
}
/** Replace the journal atomically; callers hold the publication journal lock. */
export async function replacePendingPublications(workspace, publications) {
    await writeJournal(workspace, publications);
}
/** Drop one approval path from pending rollback data after its rollback settles. */
export async function completePendingPublicationPath(workspace, path, identity) {
    await withPendingPublicationJournalLock(workspace, async () => {
        const current = readPendingPublications(workspace);
        if (current.kind !== 'ok')
            return;
        let changed = false;
        const publications = current.publications.flatMap((publication) => {
            if (identity !== undefined &&
                (publication.change !== identity.change || publication.runId !== identity.runId)) {
                return [publication];
            }
            if (!publication.paths.some((entry) => entry.path === path))
                return [publication];
            changed = true;
            const paths = publication.paths.filter((entry) => entry.path !== path);
            return paths.length === 0 ? [] : [{ ...publication, paths }];
        });
        if (changed)
            await writeJournal(workspace, publications);
    });
}
/**
 * Roll back one unfinished publication's approvals: restore prior bytes for
 * replaced approvals still owned by the attempt, remove created approvals still
 * owned by it, and leave newer successor approvals untouched. Returns false
 * when a destination is unreadable or ownership cannot be proven (fail closed).
 */
export async function rollbackPendingPublication(workspace, publication) {
    let complete = true;
    for (const entry of publication.paths) {
        const target = join(workspace, entry.path);
        let current;
        try {
            current = readFileSync(target, 'utf8');
        }
        catch (error) {
            if (error.code === 'ENOENT')
                current = undefined;
            else {
                complete = false;
                continue;
            }
        }
        if (current !== undefined) {
            let currentTime;
            try {
                const parsed = JSON.parse(current);
                currentTime = typeof parsed.time === 'string' ? parsed.time : undefined;
            }
            catch {
                // Unreadable/corrupt destination is never ours to overwrite.
                complete = false;
                continue;
            }
            if (publication.approvalTime === undefined) {
                // Without the attempt's ownership stamp, never touch existing evidence.
                complete = false;
                continue;
            }
            if (currentTime !== publication.approvalTime) {
                // A newer successor approval owns the destination: preserve it.
                continue;
            }
        }
        try {
            if (entry.prior !== undefined) {
                const temporary = `${target}.rollback.${process.pid}`;
                await writeFile(temporary, entry.prior, 'utf8');
                await rename(temporary, target);
            }
            else if (current !== undefined) {
                await unlink(target);
            }
        }
        catch {
            complete = false;
        }
    }
    return complete;
}
/** Read the prior portable approval bytes for rollback, failing closed on unreadable files. */
export function priorApprovalBytes(workspace, path) {
    try {
        return readFileSync(join(workspace, path), 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return undefined;
        throw error;
    }
}
