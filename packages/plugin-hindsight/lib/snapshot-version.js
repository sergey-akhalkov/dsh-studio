/** Whole-memory snapshot metadata, logical freshness and losing-snapshot retention. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
export const SNAPSHOT_METADATA_SCHEMA_VERSION = 1;
/**
 * Advance the logical mutation clock only for included memory mutations or
 * content changes. Re-exporting unchanged/older data later never looks newer.
 */
export function advanceLogicalClock(previous, input) {
    if (input.heartbeat === true) {
        return (previous ?? {
            clock: 0,
            mutationCount: Math.max(0, Math.trunc(input.mutationCount)),
            contentHash: input.contentHash,
        });
    }
    if (previous === undefined) {
        return {
            clock: Math.max(1, Math.max(0, Math.trunc(input.mutationCount))),
            mutationCount: Math.max(0, Math.trunc(input.mutationCount)),
            contentHash: input.contentHash,
        };
    }
    const mutationCount = Math.max(0, Math.trunc(input.mutationCount));
    const delta = Math.max(0, mutationCount - previous.mutationCount);
    const contentChanged = input.contentHash !== previous.contentHash;
    if (delta === 0 && !contentChanged)
        return previous;
    const advance = Math.max(delta, contentChanged ? 1 : 0);
    return {
        clock: previous.clock + advance,
        mutationCount: Math.max(previous.mutationCount, mutationCount),
        contentHash: input.contentHash,
    };
}
/** SHA-256 of every file carried by a snapshot archive. */
export function snapshotChecksums(files) {
    const checksums = {};
    for (const [path, bytes] of [...files.entries()].sort(([left], [right]) => left.localeCompare(right))) {
        checksums[path] = createHash('sha256').update(bytes).digest('hex');
    }
    return checksums;
}
function sha256Text(text) {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}
/** Build complete snapshot metadata with lineage, checksums and a monotonic data version. */
export function createSnapshotMetadata(input) {
    if (typeof input.contentHash !== 'string' || input.contentHash.trim() === '') {
        throw new Error('snapshot content hash is required');
    }
    if (typeof input.writerNodeId !== 'string' || input.writerNodeId.trim() === '') {
        throw new Error('snapshot writer node id is required');
    }
    if (!Number.isInteger(input.writerGeneration) || input.writerGeneration < 0) {
        throw new Error('snapshot writer generation must be a non-negative integer');
    }
    const previous = input.previousClock ??
        (input.parent === undefined || input.parent === null
            ? undefined
            : {
                clock: input.parent.logicalClock,
                mutationCount: 0,
                contentHash: input.parent.contentHash,
            });
    const clock = advanceLogicalClock(previous, {
        mutationCount: input.mutationCount,
        contentHash: input.contentHash,
        ...(input.heartbeat === undefined ? {} : { heartbeat: input.heartbeat }),
    });
    const parentId = input.parent?.generationId ?? null;
    const ancestorIds = input.parent === undefined || input.parent === null
        ? []
        : [
            input.parent.generationId,
            ...input.parent.ancestorIds.filter((id) => id !== input.parent?.generationId),
        ];
    const createdAt = input.createdAt ?? new Date().toISOString();
    const generationId = input.generationId ??
        `snap-${sha256Text(`${input.writerNodeId}:${input.writerGeneration}:${clock.clock}:${input.contentHash}:${parentId ?? 'root'}`).slice(0, 24)}`;
    return {
        metadata: {
            schemaVersion: SNAPSHOT_METADATA_SCHEMA_VERSION,
            generationId,
            parentId,
            ancestorIds,
            contentHash: input.contentHash,
            checksums: { ...input.checksums },
            banks: input.banks.map((bank) => ({ ...bank })),
            writer: { nodeId: input.writerNodeId, generation: input.writerGeneration },
            logicalClock: clock.clock,
            createdAt,
        },
        clock,
    };
}
function nodeIdTieBreak(left, right) {
    if (left.writer.nodeId !== right.writer.nodeId) {
        return left.writer.nodeId > right.writer.nodeId ? 'left' : 'right';
    }
    if (left.writer.generation !== right.writer.generation) {
        return left.writer.generation > right.writer.generation ? 'left' : 'right';
    }
    if (left.contentHash !== right.contentHash) {
        return left.contentHash > right.contentHash ? 'left' : 'right';
    }
    return 'equal';
}
/**
 * Compare two complete snapshots. Lineage wins first, then the logical data
 * version; equal versions use a deterministic node/generation/hash tie-break.
 * Export and Git times are never consulted for freshness.
 */
export function compareSnapshotFreshness(left, right, options = {}) {
    const skew = options.clockSkewMs ?? 0;
    const tolerance = options.clockSkewToleranceMs;
    const limited = tolerance !== undefined && Number.isFinite(skew) && Math.abs(skew) > tolerance;
    const clockTrust = limited
        ? {
            limited: true,
            message: 'Writer clocks differ beyond the configured tolerance; freshness uses the data version and deterministic tie-break only.',
        }
        : { limited: false };
    if (left.generationId === right.generationId) {
        return { winner: 'equal', reason: 'equal', clockTrust };
    }
    if (right.ancestorIds.includes(left.generationId)) {
        return { winner: 'right', reason: 'causal-continuation', clockTrust };
    }
    if (left.ancestorIds.includes(right.generationId)) {
        return { winner: 'left', reason: 'causal-continuation', clockTrust };
    }
    if (left.logicalClock !== right.logicalClock) {
        return {
            winner: left.logicalClock > right.logicalClock ? 'left' : 'right',
            reason: 'data-version',
            clockTrust,
        };
    }
    const tie = nodeIdTieBreak(left, right);
    return { winner: tie, reason: tie === 'equal' ? 'equal' : 'tie-break', clockTrust };
}
/** Choose the winning whole memory and identify the losing snapshot to retain. */
export function selectFresherSnapshot(left, right, options = {}) {
    const comparison = compareSnapshotFreshness(left, right, options);
    if (comparison.winner === 'right')
        return { winner: right, loser: left, comparison };
    return { winner: left, loser: right, comparison };
}
/** Fold a set of candidate snapshots into one winner deterministically. */
export function selectFreshestSnapshot(snapshots, options = {}) {
    if (snapshots.length === 0)
        return undefined;
    let best = snapshots[0];
    for (const candidate of snapshots.slice(1)) {
        best = selectFresherSnapshot(best, candidate, options).winner;
    }
    return best;
}
/**
 * Durably retain a losing snapshot in quarantine with the comparison record.
 * The active runtime never reads quarantine as active memory.
 */
export function retainLosingSnapshot(quarantineRoot, selection, archiveBytes, options = {}) {
    const root = resolve(quarantineRoot);
    const directory = join(root, `${selection.loser.generationId}-${randomUUID().slice(0, 8)}`);
    mkdirSync(directory, { recursive: true });
    const archiveFileName = options.archiveFileName ?? 'snapshot.zip';
    let archivePath;
    if (archiveBytes !== undefined) {
        archivePath = join(directory, archiveFileName);
        writeFileSync(archivePath, archiveBytes);
    }
    const record = {
        schemaVersion: 1,
        retainedAt: options.retainedAt ?? new Date().toISOString(),
        winner: selection.winner,
        loser: selection.loser,
        comparison: selection.comparison,
        ...(archivePath === undefined ? {} : { archiveFile: archiveFileName }),
    };
    const recordPath = join(directory, 'comparison.json');
    writeFileSync(recordPath, JSON.stringify(record, null, 2), 'utf8');
    return {
        directory,
        recordPath,
        ...(archivePath === undefined ? {} : { archivePath }),
    };
}
