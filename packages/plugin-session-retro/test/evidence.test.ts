import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {
  SessionEventRecord,
  SessionLogSnapshot,
  SessionRecord,
} from '@deepseek-ai/dsh-session-query'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { collectEvidence, DIGEST_MAX_BYTES, type SessionQuery } from '../src/host/evidence.ts'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = Date.parse('2026-12-08T12:00:00.000Z')
/** The first run's 24-hour upper cutoff. */
const CUTOFF = NOW - DAY

const cleanups: Array<() => Promise<void>> = []
let seq = 0

beforeEach(() => {
  seq = 0
})

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'session-retro-evidence-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

async function writeRepoFile(root: string, path: string, content: string): Promise<void> {
  const file = join(root, path)
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, content, 'utf8')
}

function event(type: string, time: number, data: Record<string, unknown> = {}) {
  seq += 1
  return { type, seq, time, data }
}

function userMessage(text: string, time: number, sourceKind = 'user') {
  return event('user/message', time, {
    source: { kind: sourceKind },
    content: [{ type: 'text', text }],
  })
}

function turnStart(time: number) {
  return event('turn/start', time, { turn: 1 })
}

function turnEnd(time: number) {
  return event('turn/end', time, { turn: 1, reason: { kind: 'completed' } })
}

function record(id: string, cwd: string | undefined, parentSession?: string): SessionRecord {
  return {
    header: {
      version: 4,
      id: id as unknown as SessionId,
      createdAt: NOW - 2 * DAY,
      ...(cwd === undefined ? {} : { cwd }),
      ...(parentSession === undefined
        ? {}
        : { parentSession: parentSession as unknown as SessionId }),
      isSeeded: parentSession !== undefined,
    },
    live: false,
    persisted: true,
  } as SessionRecord
}

function snapshot(
  id: string,
  events: ReturnType<typeof event>[],
  inheritedEventCount = 0,
): SessionLogSnapshot {
  return {
    session: record(id, 'workspace').header,
    inheritedEventCount: inheritedEventCount as SessionLogSnapshot['inheritedEventCount'],
    // Real logs number seq per session from 1; fixtures renumber so processed
    // positions are meaningful across cases.
    events: events.map((entry, index) => ({
      ...entry,
      seq: index + 1,
    })) as unknown as SessionLogSnapshot['events'],
  }
}

class FakeQuery implements SessionQuery {
  readonly snapshotReads: string[] = []
  readonly eventReads: string[] = []
  maxConcurrentReads = 0
  private concurrentReads = 0
  private readonly sessions: readonly SessionRecord[]
  private readonly snapshots: ReadonlyMap<string, SessionLogSnapshot>
  private readonly delayMs: number
  private readonly unreadableSnapshots: ReadonlySet<string>

  constructor(
    sessions: readonly SessionRecord[],
    snapshots: ReadonlyMap<string, SessionLogSnapshot>,
    options: { delayMs?: number; unreadableSnapshots?: readonly string[] } = {},
  ) {
    this.sessions = sessions
    this.snapshots = snapshots
    this.delayMs = options.delayMs ?? 0
    this.unreadableSnapshots = new Set(options.unreadableSnapshots ?? [])
  }

  async listSessions(): Promise<SessionRecord[]> {
    return [...this.sessions]
  }

  async listEvents(sessionId: SessionId): Promise<SessionEventRecord[]> {
    this.eventReads.push(String(sessionId))
    const source = this.snapshots.get(String(sessionId))
    return (source?.events ?? []).map((value) => ({
      sessionId,
      seq: value.seq,
      type: value.type,
      time: value.time,
      surface: 'current',
    })) as unknown as SessionEventRecord[]
  }

  async readSession(sessionId: SessionId): Promise<SessionLogSnapshot> {
    this.snapshotReads.push(String(sessionId))
    if (this.unreadableSnapshots.has(String(sessionId))) throw new Error('unreadable')
    this.concurrentReads += 1
    this.maxConcurrentReads = Math.max(this.maxConcurrentReads, this.concurrentReads)
    try {
      if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs))
      const source = this.snapshots.get(String(sessionId))
      if (source === undefined) throw new Error('missing')
      return source
    } finally {
      this.concurrentReads -= 1
    }
  }
}

function queryOf(
  entries: Array<{ record: SessionRecord; snapshot: SessionLogSnapshot }>,
  options: { delayMs?: number; unreadableSnapshots?: readonly string[] } = {},
): FakeQuery {
  return new FakeQuery(
    entries.map((entry) => entry.record),
    new Map(entries.map((entry) => [String(entry.record.header.id), entry.snapshot])),
    options,
  )
}

describe('session retrospective window selection', () => {
  it('covers retained history on a first run and states every source coverage explicitly', async () => {
    const root = await tempRepo()
    const query = queryOf([
      {
        record: record('root', root),
        snapshot: snapshot('root', [
          turnStart(CUTOFF - 2 * HOUR),
          userMessage('Please stop rewriting unrelated files.', CUTOFF - 3 * HOUR),
          turnEnd(CUTOFF - 1 * HOUR),
        ]),
      },
    ])
    const digest = await collectEvidence(query, { repoRoot: root, until: CUTOFF })

    expect(digest.window).toEqual({
      from: null,
      to: new Date(CUTOFF).toISOString(),
      firstRun: true,
    })
    expect(digest.sessions).toMatchObject({ examined: 1, sameWorkspace: 1, eligible: 1, read: 1 })
    expect(digest.ownerFeedback).toHaveLength(1)
    expect(digest.ownerFeedback[0]?.text).toBe('Please stop rewriting unrelated files.')
    expect(digest.ownerFeedback[0]?.session).toBe('s1')
    expect(digest.coverage.map((source) => source.source)).toEqual([
      'sessions',
      'reviews',
      'checkpoints',
      'changes',
    ])
    for (const source of digest.coverage.filter((entry) => entry.source !== 'sessions')) {
      expect(source.empty).toBe(true)
      expect(source.examined).toBe(0)
    }
    expect(digest.complete).toBe(true)
    expect(digest.gaps).toEqual([])
  })

  it('excludes a session exactly at the cutoff and includes it in the next window', async () => {
    const root = await tempRepo()
    const entries = [
      {
        record: record('edge', root),
        snapshot: snapshot('edge', [
          userMessage('Earlier owner correction', CUTOFF - 2 * HOUR),
          turnStart(CUTOFF - 2 * HOUR),
          turnEnd(CUTOFF),
        ]),
      },
      {
        record: record('old', root),
        snapshot: snapshot('old', [
          userMessage('Old window', CUTOFF - 3 * DAY),
          turnEnd(CUTOFF - 2 * DAY),
        ]),
      },
    ]
    const first = await collectEvidence(queryOf(entries), { repoRoot: root, until: CUTOFF })
    expect(first.sessions.excludedTooRecent).toBe(1)
    expect(first.sessions.eligible).toBe(1)

    const second = await collectEvidence(queryOf(entries), {
      repoRoot: root,
      since: CUTOFF,
      until: CUTOFF + 7 * DAY,
    })
    expect(second.sessions.excludedBeforeWindow).toBe(1)
    expect(second.sessions.eligible).toBe(1)
    // The session was never read in the first window, so its older owner text
    // is still evidence; processed positions, not the time cutoff, prevent repeats.
    expect(second.ownerFeedback.map((entry) => entry.text)).toEqual(['Earlier owner correction'])
  })

  it('includes same-workspace subagents and excludes a foreign cwd and an open turn', async () => {
    const root = await tempRepo()
    const query = queryOf([
      {
        record: record('root', root),
        snapshot: snapshot('root', [
          userMessage('root', CUTOFF - 5 * HOUR),
          turnEnd(CUTOFF - 4 * HOUR),
        ]),
      },
      {
        record: record('child', root, 'root'),
        snapshot: snapshot('child', [
          userMessage('child', CUTOFF - 4 * HOUR),
          turnEnd(CUTOFF - 3 * HOUR),
        ]),
      },
      {
        record: record('foreign', '/elsewhere/other-project', 'root'),
        snapshot: snapshot('foreign', [
          userMessage('foreign', CUTOFF - 3 * HOUR),
          turnEnd(CUTOFF - 2 * HOUR),
        ]),
      },
      {
        record: record('open', root),
        snapshot: snapshot('open', [
          turnStart(CUTOFF - 2 * HOUR),
          userMessage('open', CUTOFF - 2 * HOUR),
        ]),
      },
    ])
    const digest = await collectEvidence(query, { repoRoot: root, until: CUTOFF })

    expect(digest.ownerFeedback.map((entry) => entry.text).sort()).toEqual(['child', 'root'])
    expect(digest.sessions).toMatchObject({
      sameWorkspace: 3,
      eligible: 2,
      excludedForeignCwd: 1,
      excludedOpenTurn: 1,
    })
    // A foreign cwd is filtered before any event content is opened.
    expect(query.eventReads).not.toContain('foreign')
    expect(query.snapshotReads).not.toContain('foreign')
  })

  it('inherits a missing cwd from the parent but never overrides an explicit foreign cwd', async () => {
    const root = await tempRepo()
    const digest = await collectEvidence(
      queryOf([
        { record: record('root', root), snapshot: snapshot('root', [turnEnd(CUTOFF - 1 * HOUR)]) },
        {
          record: record('inherited', undefined, 'root'),
          snapshot: snapshot('inherited', [
            userMessage('inherited child', CUTOFF - 2 * HOUR),
            turnEnd(CUTOFF - 1 * HOUR),
          ]),
        },
      ]),
      { repoRoot: root, until: CUTOFF },
    )
    expect(digest.ownerFeedback.map((entry) => entry.text)).toEqual(['inherited child'])
    expect(digest.sessions.excludedUnresolvedScope).toBe(0)
  })

  it('skips inherited prefixes and processed positions from resumed sessions', async () => {
    const root = await tempRepo()
    const inherited = snapshot(
      'seeded',
      [
        userMessage('OLD INHERITED TEXT', CUTOFF - 5 * HOUR),
        turnEnd(CUTOFF - 4 * HOUR),
        userMessage('NEW OWN TEXT', CUTOFF - 3 * HOUR),
        turnEnd(CUTOFF - 2 * HOUR),
      ],
      2,
    )
    const processed = snapshot('resumed', [
      userMessage('OLD PROCESSED TEXT', CUTOFF - 8 * HOUR),
      turnEnd(CUTOFF - 7 * HOUR),
      userMessage('RESUMED NEW TEXT', CUTOFF - 2 * HOUR),
      turnEnd(CUTOFF - 1 * HOUR),
    ])
    const digest = await collectEvidence(
      queryOf([
        { record: record('seeded', root), snapshot: inherited },
        { record: record('resumed', root), snapshot: processed },
      ]),
      { repoRoot: root, until: CUTOFF, processed: { resumed: 2 } },
    )

    const texts = digest.ownerFeedback.map((entry) => entry.text)
    expect(texts).toContain('NEW OWN TEXT')
    expect(texts).toContain('RESUMED NEW TEXT')
    expect(texts).not.toContain('OLD INHERITED TEXT')
    expect(texts).not.toContain('OLD PROCESSED TEXT')
    expect(digest.sessions.inheritedEventsSkipped).toBe(2)
    expect(digest.sessions.processedEventsSkipped).toBe(2)
    expect(digest.processed.seeded).toBeGreaterThan(0)
  })

  it('keeps direct owner text and counts injected messages without quoting them', async () => {
    const root = await tempRepo()
    const digest = await collectEvidence(
      queryOf([
        {
          record: record('root', root),
          snapshot: snapshot('root', [
            userMessage('owner words', CUTOFF - 3 * HOUR),
            userMessage('injected notice', CUTOFF - 2 * HOUR, 'goal-continuity'),
            turnEnd(CUTOFF - 1 * HOUR),
          ]),
        },
      ]),
      { repoRoot: root, until: CUTOFF },
    )
    expect(digest.ownerFeedback.map((entry) => entry.text)).toEqual(['owner words'])
    expect(digest.injectedMessages).toBe(1)
    expect(JSON.stringify(digest)).not.toContain('injected notice')
  })
})

describe('session retrospective record joins', () => {
  const PARSE_TIME = '2026-12-07T10:00:00.000Z'

  function review(fields: Record<string, unknown>): string {
    return `${JSON.stringify(
      {
        rule: 'task-review',
        change: 'change-a',
        scope: 'task',
        taskId: 't1',
        digest: 'a'.repeat(64),
        worktreeDigest: 'b'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'spawn' },
        time: PARSE_TIME,
        ...fields,
      },
      null,
      2,
    )}\n`
  }

  it('joins reviews, checkpoints, and changes and counts a linked finding once', async () => {
    const root = await tempRepo()
    await writeRepoFile(
      root,
      'openspec/changes/change-a/proposal.md',
      '# Proposal\n\nFixes #4\nRefs #6\n',
    )
    await writeRepoFile(
      root,
      'openspec/changes/change-a/tasks.md',
      '# Tasks\n\n- [x] 1. Edit `scripts/x.ts`\n- [x] 2. Add `packages/y/src/index.ts`\n- [ ] 3. Later\n',
    )
    const finding = review({
      verdict: 'FINDINGS',
      findings: [
        {
          severity: 'P1',
          class: 'missing-test',
          title: 'No test for the retry path',
          evidence: 'e',
          fix: 'f',
        },
      ],
    })
    await writeRepoFile(root, 'openspec/changes/change-a/reviews/t1.json', finding)
    await writeRepoFile(root, '.dsh/workflows/records/task-review/change-a/tasks/t1.json', finding)
    await writeRepoFile(
      root,
      '.dsh/work-checkpoints/0123456789abcdef/1.json',
      `${JSON.stringify({
        outcome: 'continue',
        turn: 1,
        lanes: [],
        next: 'next',
        bottleneck: { id: 'b', owner: 'lead', action: 'lead_action', targets: ['scripts/x.ts'] },
      })}\n`,
    )
    await writeRepoFile(
      root,
      'openspec/changes/archive/2026-11-01-old/proposal.md',
      '# Proposal\n\nFixes #9\nRefs #8\n',
    )
    await writeRepoFile(root, 'openspec/changes/archive/2026-11-01-old/tasks.md', '# Tasks\n')

    const query = queryOf([
      {
        record: record('root', root),
        snapshot: snapshot('root', [
          userMessage('owner', CUTOFF - 2 * HOUR),
          turnEnd(CUTOFF - 1 * HOUR),
        ]),
      },
    ])
    const digest = await collectEvidence(query, { repoRoot: root, until: CUTOFF })

    // The committed and local copies share the same identity, so the class counts once.
    expect(digest.findings).toEqual([
      { class: 'missing-test', count: 1, example: 'No test for the retry path' },
    ])
    expect(digest.checkpoints).toEqual([
      { outcome: 'continue', turn: 1, bottleneck: 'lead_action', remedy: 'scripts/x.ts' },
    ])
    const active = digest.changes.find((change) => change.name === 'change-a')
    expect(active).toMatchObject({
      state: 'active',
      checkedTasks: 2,
      reviewRecords: 0,
      missingReviewRecords: 2,
      fixes: [4],
    })
    expect(active?.scope).toEqual(['packages/y/src/index.ts', 'scripts/x.ts'])
    const archived = digest.changes.find((change) => change.name === 'old')
    expect(archived).toMatchObject({ state: 'archived', fixes: [9] })
    expect(digest.complete).toBe(false)
    expect(digest.gaps.join(' ')).toContain('checked task(s) have no readable review record')
    expect(digest.coverage.find((source) => source.source === 'reviews')?.missing).toBe(2)

    // Deterministic ordering: a second collection returns the same digest.
    const again = await collectEvidence(
      queryOf([
        {
          record: record('root', root),
          snapshot: snapshot('root', [
            userMessage('owner', CUTOFF - 2 * HOUR),
            turnEnd(CUTOFF - 1 * HOUR),
          ]),
        },
      ]),
      { repoRoot: root, until: CUTOFF },
    )
    expect(again).toEqual(digest)
  })

  it('establishes complete coverage when every checked task has a PASS record', async () => {
    const root = await tempRepo()
    await writeRepoFile(root, 'openspec/changes/change-a/proposal.md', '# Proposal\n')
    await writeRepoFile(
      root,
      'openspec/changes/change-a/tasks.md',
      '# Tasks\n\n- [x] 1. Add a test\n',
    )
    await writeRepoFile(root, 'openspec/changes/change-a/reviews/t1.json', review({}))

    const digest = await collectEvidence(queryOf([]), { repoRoot: root, until: CUTOFF })
    expect(digest.complete).toBe(true)
    expect(digest.gaps).toEqual([])
    expect(digest.changes.find((change) => change.name === 'change-a')).toMatchObject({
      checkedTasks: 1,
      reviewRecords: 1,
      missingReviewRecords: 0,
    })
  })

  it('reports unreadable sources as explicit coverage gaps', async () => {
    const root = await tempRepo()
    await writeRepoFile(root, 'openspec/changes/change-a/reviews/broken.json', '{ not json')
    await writeRepoFile(
      root,
      '.dsh/work-checkpoints/0123456789abcdef/1.json',
      '{"outcome":"bogus"}',
    )

    const digest = await collectEvidence(queryOf([]), { repoRoot: root, until: CUTOFF })
    expect(digest.complete).toBe(false)
    expect(digest.coverage.find((source) => source.source === 'reviews')?.unreadable).toBe(1)
    expect(digest.coverage.find((source) => source.source === 'checkpoints')?.unreadable).toBe(1)
    expect(digest.gaps.join(' ')).toContain('review record(s) unreadable')
    expect(digest.gaps.join(' ')).toContain('checkpoint record(s) unreadable')
  })
})

describe('session retrospective bounds', () => {
  it('reads eligible sessions in batches with at most two snapshot reads in flight', async () => {
    const root = await tempRepo()
    const entries = Array.from({ length: 40 }, (_, index) => ({
      record: record(`s${String(index)}`, root),
      snapshot: snapshot(`s${String(index)}`, [
        userMessage(`owner ${String(index)}`, CUTOFF - 2 * HOUR),
        turnEnd(CUTOFF - 1 * HOUR),
      ]),
    }))
    const query = queryOf(entries, { delayMs: 2 })
    const digest = await collectEvidence(query, { repoRoot: root, until: CUTOFF })
    expect(query.snapshotReads).toHaveLength(40)
    expect(query.maxConcurrentReads).toBe(2)
    expect(digest.sessions.read).toBe(40)
  })

  it('keeps the combined digest inside 32 KiB and reports omitted examples', async () => {
    const root = await tempRepo()
    const longText = 'A repeated owner correction about the same wasted rewrite. '.repeat(10)
    const entries = Array.from({ length: 10 }, (_, session) => ({
      record: record(`s${String(session)}`, root),
      snapshot: snapshot(
        `s${String(session)}`,
        Array.from({ length: 60 }, (_, index) =>
          userMessage(`${String(index)} ${longText}`, CUTOFF - (index + 2) * MINUTE),
        ),
      ),
    }))
    const digest = await collectEvidence(queryOf(entries), { repoRoot: root, until: CUTOFF })
    const bytes = Buffer.byteLength(JSON.stringify(digest), 'utf8')
    expect(bytes).toBeLessThanOrEqual(DIGEST_MAX_BYTES)
    expect(digest.omitted.ownerFeedback).toBeGreaterThan(0)
    expect(digest.coverage.find((source) => source.source === 'sessions')?.omitted).toBeGreaterThan(
      0,
    )
    expect(digest.ownerFeedback.length).toBeLessThan(600)
    // A dropped example could have been the recurrence that keeps a quiet window
    // open, so the window is not complete even though every source was readable.
    expect(digest.complete).toBe(false)
    expect(digest.gaps.join(' ')).toContain('dropped to keep the digest inside its bound')
  })

  it('never returns a full transcript and truncates an oversized owner message', async () => {
    const root = await tempRepo()
    const fullText = `BEGIN ${'private detail '.repeat(500)}END`
    const digest = await collectEvidence(
      queryOf([
        {
          record: record('root', root),
          snapshot: snapshot('root', [
            userMessage(fullText, CUTOFF - 2 * HOUR),
            turnEnd(CUTOFF - 1 * HOUR),
          ]),
        },
      ]),
      { repoRoot: root, until: CUTOFF },
    )
    const serialized = JSON.stringify(digest)
    expect(serialized).not.toContain('END')
    expect(digest.ownerFeedback[0]?.truncated).toBe(true)
    expect(digest.ownerFeedback[0]?.text.length).toBeLessThanOrEqual(280)
  })

  it('reports an unreadable snapshot as a gap instead of claiming quiet coverage', async () => {
    const root = await tempRepo()
    const digest = await collectEvidence(
      queryOf(
        [
          {
            record: record('root', root),
            snapshot: snapshot('root', [
              userMessage('owner', CUTOFF - 2 * HOUR),
              turnEnd(CUTOFF - 1 * HOUR),
            ]),
          },
        ],
        { unreadableSnapshots: ['root'] },
      ),
      { repoRoot: root, until: CUTOFF },
    )
    expect(digest.complete).toBe(false)
    expect(digest.sessions.unreadable).toBe(1)
    expect(digest.gaps.join(' ')).toContain('session snapshot(s) unreadable')
  })
})
