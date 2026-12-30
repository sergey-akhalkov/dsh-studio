import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  advanceLogicalClock,
  compareSnapshotFreshness,
  createSnapshotMetadata,
  retainLosingSnapshot,
  type SnapshotMetadata,
  selectFresherSnapshot,
  snapshotChecksums,
} from '../lib/index.js'

const tempDirs: string[] = []

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-snapshot-'))
  tempDirs.push(directory)
  return directory
}

function snapshot(options: {
  id: string
  clock: number
  contentHash?: string
  node?: string
  generation?: number
  parent?: SnapshotMetadata | null
  exportedAt?: string
  createdAt?: string
  checksums?: Record<string, string>
}): SnapshotMetadata {
  return {
    schemaVersion: 1,
    generationId: options.id,
    parentId: options.parent?.generationId ?? null,
    ancestorIds:
      options.parent === undefined || options.parent === null
        ? []
        : [options.parent.generationId, ...options.parent.ancestorIds],
    contentHash: options.contentHash ?? `hash-${options.id}`,
    checksums: options.checksums ?? { 'manifest.json': `sha-${options.id}` },
    banks: [
      { bankId: 'coding-agent::repo', exportedAt: options.exportedAt ?? '2026-12-30T10:00:00Z' },
    ],
    writer: { nodeId: options.node ?? 'pc-1', generation: options.generation ?? 1 },
    logicalClock: options.clock,
    createdAt: options.createdAt ?? '2026-12-30T10:00:00Z',
  }
}

describe('snapshot versioning and conflict winner', () => {
  it('advances the logical clock only for included mutations or content changes, never heartbeat or unchanged re-export', () => {
    const state = advanceLogicalClock(undefined, { mutationCount: 3, contentHash: 'content-a' })
    expect(state.clock).toBe(3)
    expect(advanceLogicalClock(state, { mutationCount: 3, contentHash: 'content-a' })).toEqual(
      state,
    )
    expect(
      advanceLogicalClock(state, {
        mutationCount: 99,
        contentHash: 'ignored-heartbeat',
        heartbeat: true,
      }),
    ).toEqual(state)
    const laterOlderData = advanceLogicalClock(state, {
      mutationCount: 3,
      contentHash: 'content-a',
    })
    expect(laterOlderData.clock).toBe(3)

    const mutation = advanceLogicalClock(laterOlderData, {
      mutationCount: 5,
      contentHash: 'content-b',
    })
    expect(mutation.clock).toBe(5)
    const contentOnly = advanceLogicalClock(mutation, {
      mutationCount: 5,
      contentHash: 'content-c',
    })
    expect(contentOnly.clock).toBe(6)
    const olderCount = advanceLogicalClock(contentOnly, {
      mutationCount: 1,
      contentHash: 'content-c',
    })
    expect(olderCount.clock).toBe(6)
  })

  it('builds parent lineage, per-bank times, writer identity and checksums and chooses the fresher whole memory', () => {
    const files = new Map<string, Uint8Array>([
      ['manifest.json', new TextEncoder().encode('{"schema_version":1}')],
      ['documents/000000.json', new TextEncoder().encode('{"id":"doc-1"}')],
    ])
    const checksums = snapshotChecksums(files)
    expect(Object.keys(checksums)).toEqual(['documents/000000.json', 'manifest.json'])
    expect(checksums['manifest.json']).toMatch(/^[a-f0-9]{64}$/u)

    const parent = snapshot({
      id: 'root',
      clock: 2,
      createdAt: '2026-12-30T09:00:00Z',
    })
    const built = createSnapshotMetadata({
      contentHash: 'hash-child',
      checksums,
      banks: [
        { bankId: 'b1', exportedAt: '2026-12-30T10:00:00Z' },
        { bankId: 'b2', exportedAt: '2026-12-30T10:00:01Z' },
      ],
      writerNodeId: 'pc-1',
      writerGeneration: 4,
      mutationCount: 5,
      parent,
      previousClock: { clock: 2, mutationCount: 2, contentHash: parent.contentHash },
      createdAt: '2026-12-30T10:00:02Z',
      generationId: 'child',
    })
    expect(built.metadata).toMatchObject({
      schemaVersion: 1,
      generationId: 'child',
      parentId: 'root',
      ancestorIds: ['root'],
      contentHash: 'hash-child',
      checksums,
      writer: { nodeId: 'pc-1', generation: 4 },
      logicalClock: 5,
      banks: [
        { bankId: 'b1', exportedAt: '2026-12-30T10:00:00Z' },
        { bankId: 'b2', exportedAt: '2026-12-30T10:00:01Z' },
      ],
    })

    const fresh = snapshot({
      id: 'fresh',
      clock: 9,
      exportedAt: '2026-12-29T00:00:00Z',
      createdAt: '2026-12-29T00:00:00Z',
    })
    const olderReExportedLater = snapshot({
      id: 'older',
      clock: 4,
      exportedAt: '2026-12-30T23:00:00Z',
      createdAt: '2026-12-30T23:00:00Z',
    })
    const selected = selectFresherSnapshot(olderReExportedLater, fresh)
    expect(selected.winner.generationId).toBe('fresh')
    expect(selected.comparison).toMatchObject({ winner: 'right', reason: 'data-version' })
    expect(selected.loser.generationId).toBe('older')
  })

  it('prefers a causal continuation regardless of unrelated clock values', () => {
    const ancestor = snapshot({ id: 'ancestor', clock: 12, node: 'pc-1' })
    const continuation = snapshot({
      id: 'continuation',
      clock: 3,
      node: 'pc-2',
      parent: ancestor,
    })
    const comparison = compareSnapshotFreshness(ancestor, continuation)
    expect(comparison).toMatchObject({ winner: 'right', reason: 'causal-continuation' })
    expect(selectFresherSnapshot(ancestor, continuation).winner.generationId).toBe('continuation')
    expect(compareSnapshotFreshness(continuation, ancestor)).toMatchObject({
      winner: 'left',
      reason: 'causal-continuation',
    })
  })

  it('uses a deterministic tie-break and reports clock-trust limitation', () => {
    const left = snapshot({ id: 'left', clock: 7, node: 'pc-a', contentHash: 'hash-a' })
    const right = snapshot({ id: 'right', clock: 7, node: 'pc-b', contentHash: 'hash-b' })
    expect(compareSnapshotFreshness(left, right)).toMatchObject({
      winner: 'right',
      reason: 'tie-break',
    })
    expect(compareSnapshotFreshness(right, left)).toMatchObject({
      winner: 'left',
      reason: 'tie-break',
    })
    expect(
      compareSnapshotFreshness(left, right, { clockSkewMs: 5000, clockSkewToleranceMs: 1000 }),
    ).toMatchObject({
      clockTrust: {
        limited: true,
        message: expect.stringContaining('deterministic tie-break'),
      },
      winner: 'right',
    })
    expect(
      compareSnapshotFreshness(left, right, { clockSkewMs: 500, clockSkewToleranceMs: 1000 })
        .clockTrust.limited,
    ).toBe(false)
  })

  it('retains the losing snapshot durably with the comparison and winner record', () => {
    const winner = snapshot({ id: 'winner', clock: 10, node: 'pc-1' })
    const loser = snapshot({ id: 'loser', clock: 8, node: 'pc-2', contentHash: 'hash-loser' })
    const selection = selectFresherSnapshot(winner, loser)
    expect(selection.winner.generationId).toBe('winner')
    expect(selection.loser.generationId).toBe('loser')
    const root = tempDir()
    const archive = new TextEncoder().encode('sanitized-losing-archive')
    const retained = retainLosingSnapshot(root, selection, archive, {
      retainedAt: '2026-12-30T11:00:00Z',
    })
    expect(retained.directory.startsWith(root)).toBe(true)
    expect(readFileSync(retained.archivePath ?? '', 'utf8')).toBe('sanitized-losing-archive')
    const record = JSON.parse(readFileSync(retained.recordPath, 'utf8')) as {
      retainedAt: string
      winner: SnapshotMetadata
      loser: SnapshotMetadata
      comparison: { winner: string; reason: string }
      archiveFile: string
    }
    expect(record).toMatchObject({
      retainedAt: '2026-12-30T11:00:00Z',
      winner: { generationId: 'winner' },
      loser: { generationId: 'loser' },
      comparison: { winner: 'left', reason: 'data-version' },
      archiveFile: 'snapshot.zip',
    })
  })
})
