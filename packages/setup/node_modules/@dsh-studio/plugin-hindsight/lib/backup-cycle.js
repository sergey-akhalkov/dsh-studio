/** One complete writer-only backup cycle: full export, sanitize, build and publish. */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { sanitizeTransferBackup } from './backup-sanitizer.js';
import { TransferClient } from './export-client.js';
import { buildGeneration, } from './export-generations.js';
import { unpackArchive } from './export-zip.js';
function readState(path) {
    if (path === undefined || !existsSync(path))
        return undefined;
    try {
        const parsed = JSON.parse(readFileSync(path, 'utf8'));
        if (typeof parsed === 'object' &&
            parsed !== null &&
            typeof parsed.clock === 'object') {
            return parsed;
        }
    }
    catch {
        // A corrupt local clock state falls back to a fresh clock; publication conflict checks still apply.
    }
    return undefined;
}
function writeState(path, state) {
    if (path === undefined)
        return;
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(state, null, 2), 'utf8');
    renameSync(temporary, path);
}
function bankScopedHistory(history, bankId) {
    return {
        schemaVersion: 1,
        entries: history.entries.filter((entry) => entry.bankId === null || entry.bankId === bankId),
    };
}
/**
 * Export every bank with full scope, sanitize each archive and publish one
 * complete immutable generation. Failure never publishes a partial generation.
 */
export async function runHindsightBackupCycle(options) {
    let banks = 0;
    try {
        const client = new TransferClient({ apiUrl: options.apiUrl, ...options.client });
        const bankIds = await client.listBanks();
        banks = bankIds.length;
        if (bankIds.length === 0)
            return { status: 'empty', banks: 0 };
        const existingHistory = options.historyStore.load();
        const sanitizedBanks = [];
        for (const bankId of bankIds) {
            const transfer = await client.exportFullBank(bankId);
            const entries = unpackArchive(transfer.zip);
            const sanitized = await sanitizeTransferBackup({
                entries,
                bankId,
                clusterId: options.clusterId,
                sidecar: options.sidecar,
                existingOperationHistory: bankScopedHistory(existingHistory, bankId),
                ...(options.log === undefined ? {} : { log: options.log }),
            });
            sanitizedBanks.push({ bankId, sanitized });
        }
        const state = readState(options.clockStatePath);
        const now = (options.now ?? (() => new Date()))();
        const generation = buildGeneration({
            banks: sanitizedBanks,
            writerNodeId: options.writerNodeId,
            writerGeneration: options.writerGeneration,
            mutationCount: 0,
            existingOperationHistory: existingHistory,
            ...(state?.clock === undefined ? {} : { previousClock: state.clock }),
            ...(state?.lastSnapshot === undefined ? {} : { parent: state.lastSnapshot }),
            createdAt: now.toISOString(),
        });
        const publish = await options.publisher.publish(generation);
        if (publish.status === 'published' ||
            publish.status === 'unchanged' ||
            publish.status === 'remote-winner') {
            writeState(options.clockStatePath, {
                clock: {
                    clock: generation.snapshot.logicalClock,
                    mutationCount: 0,
                    contentHash: generation.contentHash,
                },
                ...(publish.manifest === undefined ? {} : { lastSnapshot: publish.manifest.snapshot }),
            });
        }
        if (publish.status === 'deferred') {
            return {
                status: 'deferred',
                banks,
                reason: publish.reason,
                publish,
                manifest: generation.manifest,
            };
        }
        return {
            status: publish.status,
            banks,
            ...(publish.reason === undefined ? {} : { reason: publish.reason }),
            publish,
            manifest: publish.manifest ?? generation.manifest,
        };
    }
    catch (error) {
        const reason = error instanceof Error ? error.message : 'backup cycle failed';
        options.log?.(`hindsight backup cycle failed: ${reason}`);
        return { status: 'failed', banks: banks ?? 0, reason };
    }
}
