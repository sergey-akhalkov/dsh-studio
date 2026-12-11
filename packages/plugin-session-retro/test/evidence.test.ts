import { createHash } from 'node:crypto'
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
import {
  collectEvidence,
  DIGEST_MAX_BYTES,
  type EvidenceDigest,
  type SessionQuery,
  serializeDigest,
} from '../src/host/evidence.ts'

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

function toolCall(name: string, callId: string, time: number) {
  return event('tool/call', time, { name, callId, arguments: '{}' })
}

function toolResult(callId: string | undefined, failed: boolean, time: number) {
  return event('tool/result', time, {
    ...(callId === undefined ? {} : { message: { source: { callId } } }),
    ...(failed ? { error: { name: 'tool-error' } } : {}),
  })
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
  private readonly listSessionsFails: boolean

  constructor(
    sessions: readonly SessionRecord[],
    snapshots: ReadonlyMap<string, SessionLogSnapshot>,
    options: {
      delayMs?: number
      unreadableSnapshots?: readonly string[]
      listSessionsFails?: boolean
    } = {},
  ) {
    this.sessions = sessions
    this.snapshots = snapshots
    this.delayMs = options.delayMs ?? 0
    this.unreadableSnapshots = new Set(options.unreadableSnapshots ?? [])
    this.listSessionsFails = options.listSessionsFails ?? false
  }

  async listSessions(): Promise<SessionRecord[]> {
    if (this.listSessionsFails) throw new Error('corpus unreadable')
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
  options: {
    delayMs?: number
    unreadableSnapshots?: readonly string[]
    listSessionsFails?: boolean
  } = {},
): FakeQuery {
  return new FakeQuery(
    entries.map((entry) => entry.record),
    new Map(entries.map((entry) => [String(entry.record.header.id), entry.snapshot])),
    options,
  )
}

/** The workflows engine's task id: sha256 of the normalized numbered task text. */
function taskIdOf(text: string): string {
  return createHash('sha256').update(text.replace(/\s+/gu, ' ').trim()).digest('hex').slice(0, 16)
}

/** The bounded digest from one collection; the processed map is tested separately. */
async function digestOf(
  query: SessionQuery,
  options: Parameters<typeof collectEvidence>[1],
): Promise<EvidenceDigest> {
  return (await collectEvidence(query, options)).digest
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
    const digest = await digestOf(query, { repoRoot: root, until: CUTOFF })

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

  it('returns only the event positions this window examined', async () => {
    const root = await tempRepo()
    const evidence = await collectEvidence(
      queryOf([
        {
          record: record('root', root),
          snapshot: snapshot('root', [
            turnStart(CUTOFF - 2 * HOUR),
            userMessage('owner', CUTOFF - 2 * HOUR),
            turnEnd(CUTOFF - 1 * HOUR),
          ]),
        },
      ]),
      { repoRoot: root, until: CUTOFF, processed: { stale: 9 } },
    )
    expect(evidence.processed).toEqual({ root: 3 })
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
    const first = await digestOf(queryOf(entries), { repoRoot: root, until: CUTOFF })
    expect(first.sessions.excludedTooRecent).toBe(1)
    expect(first.sessions.eligible).toBe(1)

    const second = await digestOf(queryOf(entries), {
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
    const digest = await digestOf(query, { repoRoot: root, until: CUTOFF })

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
    const digest = await digestOf(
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
    const evidence = await collectEvidence(
      queryOf([
        { record: record('seeded', root), snapshot: inherited },
        { record: record('resumed', root), snapshot: processed },
      ]),
      { repoRoot: root, until: CUTOFF, processed: { resumed: 2 } },
    )
    const digest = evidence.digest

    const texts = digest.ownerFeedback.map((entry) => entry.text)
    expect(texts).toContain('NEW OWN TEXT')
    expect(texts).toContain('RESUMED NEW TEXT')
    expect(texts).not.toContain('OLD INHERITED TEXT')
    expect(texts).not.toContain('OLD PROCESSED TEXT')
    expect(digest.sessions.inheritedEventsSkipped).toBe(2)
    expect(digest.sessions.processedEventsSkipped).toBe(2)
    expect(evidence.processed.seeded).toBeGreaterThan(0)
    // The processed map is returned beside the bounded digest, not inside it.
    expect(JSON.stringify(digest)).not.toContain('"processed"')
  })

  it('keeps direct owner text and counts injected messages without quoting them', async () => {
    const root = await tempRepo()
    const digest = await digestOf(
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

  it('checks the last own turn after the inherited prefix', async () => {
    const root = await tempRepo()
    const digest = await digestOf(
      queryOf([
        {
          record: record('settled', root, 'parent'),
          snapshot: snapshot(
            'settled',
            [
              turnStart(CUTOFF - 5 * HOUR),
              turnEnd(CUTOFF - 4 * HOUR),
              turnStart(CUTOFF - 3 * HOUR),
              userMessage('own settled text', CUTOFF - 3 * HOUR),
              turnEnd(CUTOFF - 2 * HOUR),
            ],
            3,
          ),
        },
        {
          record: record('open', root, 'parent'),
          snapshot: snapshot(
            'open',
            [
              turnStart(CUTOFF - 5 * HOUR),
              turnEnd(CUTOFF - 4 * HOUR),
              userMessage('own open text', CUTOFF - 3 * HOUR),
              turnStart(CUTOFF - 3 * HOUR),
            ],
            2,
          ),
        },
      ]),
      { repoRoot: root, until: CUTOFF },
    )
    expect(digest.ownerFeedback.map((entry) => entry.text)).toEqual(['own settled text'])
    expect(digest.sessions.excludedOpenTurn).toBe(1)
    expect(digest.sessions.eligible).toBe(1)
  })

  it('requires one own completed turn and no later own turn', async () => {
    const root = await tempRepo()
    const digest = await digestOf(
      queryOf([
        {
          record: record('message-only', root),
          snapshot: snapshot('message-only', [
            userMessage('no turn of its own', CUTOFF - 2 * HOUR),
          ]),
        },
        {
          record: record('inherited-only', root, 'parent'),
          // Only the inherited prefix completed a turn; this session did not.
          snapshot: snapshot(
            'inherited-only',
            [turnStart(CUTOFF - 4 * HOUR), turnEnd(CUTOFF - 3 * HOUR)],
            2,
          ),
        },
        {
          record: record('settled', root),
          snapshot: snapshot('settled', [turnStart(CUTOFF - 2 * HOUR), turnEnd(CUTOFF - 1 * HOUR)]),
        },
      ]),
      { repoRoot: root, until: CUTOFF },
    )
    expect(digest.sessions.eligible).toBe(1)
    expect(digest.sessions.excludedOpenTurn).toBe(2)
    expect(digest.ownerFeedback).toEqual([])
  })

  it('links tool failures by call id and keeps a bounded per-tool summary', async () => {
    const root = await tempRepo()
    const events = [
      toolCall('edit', 'call-1', CUTOFF - 9 * HOUR),
      toolResult('call-1', true, CUTOFF - 8 * HOUR),
      toolCall('edit', 'call-2', CUTOFF - 8 * HOUR),
      toolResult('call-2', true, CUTOFF - 7 * HOUR),
      toolCall('read', 'call-3', CUTOFF - 7 * HOUR),
      toolResult('call-3', false, CUTOFF - 6 * HOUR),
      toolResult('call-lost', true, CUTOFF - 5 * HOUR),
      turnEnd(CUTOFF - 1 * HOUR),
    ]
    for (let index = 0; index < 10; index += 1) {
      events.push(
        toolCall(`tool-${String(index)}`, `bounded-${String(index)}`, CUTOFF - 4 * HOUR),
        toolResult(`bounded-${String(index)}`, true, CUTOFF - 4 * HOUR),
      )
    }
    const digest = await digestOf(
      queryOf([{ record: record('root', root), snapshot: snapshot('root', events) }]),
      { repoRoot: root, until: CUTOFF },
    )
    expect(digest.toolErrors.total).toBe(13)
    expect(digest.toolErrors.unattributed).toBe(1)
    expect(digest.toolErrors.byTool).toHaveLength(8)
    expect(digest.toolErrors.byTool[0]).toEqual({ tool: 'edit', count: 2 })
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
      '# Tasks\n\n- [x] 1.1 Edit `scripts/x.ts`\n- [x] 1.2 Add `packages/y/src/index.ts`\n- [ ] 2.1 Later\n',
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
        session: 'root',
        time: PARSE_TIME,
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
    const digest = await digestOf(query, { repoRoot: root, until: CUTOFF })

    // The committed and local copies share the same identity, so the class counts once.
    expect(digest.findings).toEqual([
      {
        class: 'missing-test',
        count: 1,
        examples: [
          { change: 'change-a', title: 'No test for the retry path', evidence: 'e', fix: 'f' },
        ],
      },
    ])
    expect(digest.checkpoints).toEqual([
      {
        session: 's1',
        outcome: 'continue',
        turn: 1,
        bottleneck: 'lead_action',
        remedy: 'scripts/x.ts',
      },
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
    const again = await digestOf(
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

  it('establishes complete coverage when every checked task id has a full review record', async () => {
    const root = await tempRepo()
    await writeRepoFile(root, 'openspec/changes/change-a/proposal.md', '# Proposal\n')
    await writeRepoFile(
      root,
      'openspec/changes/change-a/tasks.md',
      '# Tasks\n\n- [x] 1.1 Add a test\n',
    )
    const approval = review({ taskId: taskIdOf('Add a test') })
    // The real writer commits the portable approval and the full local record.
    await writeRepoFile(root, 'openspec/changes/change-a/reviews/pass.json', approval)
    await writeRepoFile(
      root,
      '.dsh/workflows/records/task-review/change-a/tasks/pass.json',
      approval,
    )

    const digest = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    expect(digest.complete).toBe(true)
    expect(digest.gaps).toEqual([])
    expect(digest.changes.find((change) => change.name === 'change-a')).toMatchObject({
      checkedTasks: 1,
      reviewRecords: 1,
      missingReviewRecords: 0,
    })
  })

  it('treats a portable approval without its full review record as a coverage gap', async () => {
    const root = await tempRepo()
    await writeRepoFile(root, 'openspec/changes/change-a/proposal.md', '# Proposal\n')
    await writeRepoFile(
      root,
      'openspec/changes/change-a/tasks.md',
      '# Tasks\n\n- [x] 1.1 Add a test\n',
    )
    const approval = review({ taskId: taskIdOf('Add a test') })
    await writeRepoFile(root, 'openspec/changes/change-a/reviews/t1.json', approval)

    const onlyApproval = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    expect(onlyApproval.complete).toBe(false)
    expect(onlyApproval.gaps.join(' ')).toContain('portable approval only')
    expect(onlyApproval.changes.find((change) => change.name === 'change-a')).toMatchObject({
      checkedTasks: 1,
      reviewRecords: 1,
      missingReviewRecords: 0,
    })

    await writeRepoFile(root, '.dsh/workflows/records/task-review/change-a/tasks/t1.json', approval)
    const withFullRecord = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    expect(withFullRecord.complete).toBe(true)
    expect(withFullRecord.gaps).toEqual([])
  })

  it('does not let a failed retry cover the portable approval of a lost PASS', async () => {
    const root = await tempRepo()
    await writeRepoFile(root, 'openspec/changes/change-a/proposal.md', '# Proposal\n')
    await writeRepoFile(
      root,
      'openspec/changes/change-a/tasks.md',
      '# Tasks\n\n- [x] 1.1 Add a test\n',
    )
    const approval = review({ taskId: taskIdOf('Add a test') })
    await writeRepoFile(root, 'openspec/changes/change-a/reviews/t1.json', approval)
    const full = '.dsh/workflows/records/task-review/change-a/tasks/t1.json'
    await writeRepoFile(root, full, approval)
    const complete = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    expect(complete.complete).toBe(true)

    // The original full PASS is lost; a failed retry with the same digest and no
    // findings must not stand in for it, or the window would claim coverage and
    // close the issue.
    await writeRepoFile(root, full, review({ verdict: 'ERROR', findings: [] }))
    const failed = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    expect(failed.complete).toBe(false)
    expect(failed.gaps.join(' ')).toContain('portable approval only')
  })

  it('counts a section full review as covering a portable approval of each covered task', async () => {
    const root = await tempRepo()
    await writeRepoFile(root, 'openspec/changes/change-a/proposal.md', '# Proposal\n')
    await writeRepoFile(
      root,
      'openspec/changes/change-a/tasks.md',
      '# Tasks\n\n- [x] 1.1 Add a test\n- [x] 1.2 Add a fixture\n',
    )
    const taskA = taskIdOf('Add a test')
    const taskB = taskIdOf('Add a fixture')
    const digestValue = 'c'.repeat(64)
    // The real section writer commits one portable approval per covered task and
    // one full section record whose `taskIds` name them.
    await writeRepoFile(
      root,
      'openspec/changes/change-a/reviews/a.json',
      review({ taskId: taskA, digest: digestValue }),
    )
    await writeRepoFile(
      root,
      'openspec/changes/change-a/reviews/b.json',
      review({ taskId: taskB, digest: digestValue }),
    )
    await writeRepoFile(
      root,
      '.dsh/workflows/records/task-review/change-a/section.json',
      review({
        taskId: 'section-record',
        section: '1',
        taskIds: [taskA, taskB],
        digest: digestValue,
      }),
    )

    const digest = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    expect(digest.complete).toBe(true)
    expect(digest.gaps).toEqual([])
  })

  it('does not let a full review of one task hide a portable-only approval of another', async () => {
    const root = await tempRepo()
    await writeRepoFile(root, 'openspec/changes/change-a/proposal.md', '# Proposal\n')
    await writeRepoFile(
      root,
      'openspec/changes/change-a/tasks.md',
      '# Tasks\n\n- [x] 1.1 Add a test\n- [x] 1.2 Add a fixture\n',
    )
    const taskA = taskIdOf('Add a test')
    const taskB = taskIdOf('Add a fixture')
    const digestValue = 'd'.repeat(64)
    await writeRepoFile(
      root,
      'openspec/changes/change-a/reviews/a.json',
      review({ taskId: taskA, digest: digestValue }),
    )
    // Task B has its full record; task A has only the portable approval. A
    // window-wide flag would accept this because some full record exists.
    await writeRepoFile(
      root,
      '.dsh/workflows/records/task-review/change-a/tasks/b.json',
      review({ taskId: taskB, digest: digestValue }),
    )

    const digest = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    expect(digest.complete).toBe(false)
    expect(digest.gaps.join(' ')).toContain('portable approval only')
  })

  it('counts a section review taskIds as covering its tasks without borrowing its verdict', async () => {
    const root = await tempRepo()
    await writeRepoFile(root, 'openspec/changes/change-a/proposal.md', '# Proposal\n')
    await writeRepoFile(
      root,
      'openspec/changes/change-a/tasks.md',
      '# Tasks\n\n- [x] 1.1 Add a test\n- [x] 1.2 Add a fixture\n',
    )
    await writeRepoFile(
      root,
      '.dsh/workflows/records/task-review/change-a/tasks/section.json',
      review({
        taskId: undefined,
        section: '1',
        taskIds: [taskIdOf('Add a test'), taskIdOf('Add a fixture')],
        verdict: 'FINDINGS',
        findings: [{ class: 'missing-test', title: 'The section missed a fixture' }],
      }),
    )

    const digest = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    // The FINDINGS verdict is not a coverage failure: the tasks were reviewed.
    expect(digest.complete).toBe(true)
    expect(digest.changes.find((change) => change.name === 'change-a')).toMatchObject({
      checkedTasks: 2,
      reviewRecords: 2,
      missingReviewRecords: 0,
    })
    expect(digest.findings.map((finding) => finding.class)).toEqual(['missing-test'])
  })

  it('reports an unbound undated review as a gap instead of claiming quiet coverage', async () => {
    const root = await tempRepo()
    await writeRepoFile(
      root,
      '.dsh/workflows/records/task-review/change-a/tasks/undated.json',
      review({
        time: undefined,
        verdict: 'FINDINGS',
        findings: [{ class: 'missing-test', title: 'A repeat that cannot be dated' }],
      }),
    )

    const first = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    const second = await digestOf(queryOf([]), {
      repoRoot: root,
      since: CUTOFF,
      until: CUTOFF + 7 * DAY,
    })
    // The record may belong to either window, so neither may claim a quiet
    // absence and its findings are not counted as a fresh observation.
    expect(first.findings).toEqual([])
    expect(second.findings).toEqual([])
    expect(first.complete).toBe(false)
    expect(second.complete).toBe(false)
    expect(first.gaps.join(' ')).toContain('may belong to this window')
    expect(second.gaps.join(' ')).toContain('may belong to this window')
    expect(first.coverage.find((source) => source.source === 'reviews')?.undated).toBe(1)
    expect(second.coverage.find((source) => source.source === 'reviews')?.undated).toBe(1)
  })

  it('counts an undated review once in the window whose session it names', async () => {
    const root = await tempRepo()
    await writeRepoFile(
      root,
      '.dsh/workflows/records/task-review/change-a/tasks/undated.json',
      review({
        time: undefined,
        session: 'root',
        verdict: 'FINDINGS',
        findings: [{ class: 'missing-test', title: 'Bound by its review session' }],
      }),
    )
    const entry = {
      record: record('root', root),
      snapshot: snapshot('root', [userMessage('owner', CUTOFF - 2 * HOUR), turnEnd(CUTOFF - HOUR)]),
    }

    const first = await digestOf(queryOf([entry]), { repoRoot: root, until: CUTOFF })
    expect(first.complete).toBe(true)
    expect(first.gaps).toEqual([])
    expect(first.findings.map((finding) => finding.count)).toEqual([1])

    const second = await digestOf(queryOf([entry]), {
      repoRoot: root,
      since: CUTOFF,
      until: CUTOFF + 7 * DAY,
    })
    // The session was read in the first window only, so the finding never
    // repeats in the next one.
    expect(second.findings).toEqual([])
    expect(second.complete).toBe(false)
  })

  it('does not repeat an undated review when its session resumes in the next window', async () => {
    const root = await tempRepo()
    await writeRepoFile(
      root,
      '.dsh/workflows/records/task-review/change-a/tasks/undated.json',
      review({
        time: undefined,
        session: 'root',
        verdict: 'FINDINGS',
        findings: [{ class: 'missing-test', title: 'A repeat bound to the first window' }],
      }),
    )
    const first = await collectEvidence(
      queryOf([
        {
          record: record('root', root),
          snapshot: snapshot('root', [
            userMessage('owner', CUTOFF - 3 * HOUR),
            turnEnd(CUTOFF - 2 * HOUR),
          ]),
        },
      ]),
      { repoRoot: root, until: CUTOFF },
    )
    expect(first.digest.findings.map((finding) => finding.count)).toEqual([1])

    // The same session resumes with a new turn in the next window. The undated
    // record names that session, but it was already accounted for by the window
    // that first processed it: no fresh finding means no comment and no
    // retro:repeat from one observation.
    const second = await collectEvidence(
      queryOf([
        {
          record: record('root', root),
          snapshot: snapshot('root', [
            userMessage('owner', CUTOFF - 3 * HOUR),
            turnEnd(CUTOFF - 2 * HOUR),
            event('turn/start', CUTOFF + HOUR, { turn: 2 }),
            userMessage('more owner text', CUTOFF + HOUR),
            event('turn/end', CUTOFF + 2 * HOUR, { turn: 2, reason: { kind: 'completed' } }),
          ]),
        },
      ]),
      {
        repoRoot: root,
        since: CUTOFF,
        until: CUTOFF + 7 * DAY,
        processed: first.processed,
      },
    )
    expect(second.digest.findings).toEqual([])
    expect(second.digest.complete).toBe(true)
    expect(second.digest.gaps).toEqual([])
  })

  it('keeps the change and review phase on each finding example', async () => {
    const root = await tempRepo()
    const finding = { class: 'missing-test', title: 'Same text', evidence: 'same', fix: 'same' }
    await writeRepoFile(
      root,
      '.dsh/workflows/records/task-review/change-a/tasks/spec.json',
      review({ change: 'change-a', phase: 'spec', verdict: 'FINDINGS', findings: [finding] }),
    )
    await writeRepoFile(
      root,
      '.dsh/workflows/records/task-review/change-b/tasks/task.json',
      review({ change: 'change-b', phase: 'task', verdict: 'FINDINGS', findings: [finding] }),
    )

    const digest = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    expect(digest.findings[0]?.examples).toEqual([
      { change: 'change-a', phase: 'spec', title: 'Same text', evidence: 'same', fix: 'same' },
      { change: 'change-b', phase: 'task', title: 'Same text', evidence: 'same', fix: 'same' },
    ])
  })

  it('does not let a PASS count that matches the checked-task count hide different task ids', async () => {
    const root = await tempRepo()
    await writeRepoFile(root, 'openspec/changes/change-a/proposal.md', '# Proposal\n')
    await writeRepoFile(
      root,
      'openspec/changes/change-a/tasks.md',
      '# Tasks\n\n- [x] 1.1 Add a test\n',
    )
    // The record passes a task that is not in the current tasks.md; a count
    // comparison would accept it, the id comparison does not.
    await writeRepoFile(
      root,
      'openspec/changes/change-a/reviews/stale.json',
      review({ taskId: taskIdOf('An older edited task') }),
    )

    const digest = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    expect(digest.complete).toBe(false)
    expect(digest.changes.find((change) => change.name === 'change-a')).toMatchObject({
      checkedTasks: 1,
      reviewRecords: 0,
      missingReviewRecords: 1,
    })
    expect(digest.gaps.join(' ')).toContain('checked task(s) have no readable review record')
  })

  it('reports unreadable sources as explicit coverage gaps', async () => {
    const root = await tempRepo()
    await writeRepoFile(root, 'openspec/changes/change-a/reviews/broken.json', '{ not json')
    await writeRepoFile(
      root,
      '.dsh/work-checkpoints/0123456789abcdef/1.json',
      '{"outcome":"bogus"}',
    )

    const digest = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    expect(digest.complete).toBe(false)
    expect(digest.coverage.find((source) => source.source === 'reviews')?.unreadable).toBe(1)
    expect(digest.coverage.find((source) => source.source === 'checkpoints')?.unreadable).toBe(1)
    expect(digest.gaps.join(' ')).toContain('review record(s) unreadable')
    expect(digest.gaps.join(' ')).toContain('checkpoint record(s) unreadable')
  })

  it('keeps reading the file sources when the session corpus cannot be listed', async () => {
    const root = await tempRepo()
    await writeRepoFile(root, 'openspec/changes/change-a/proposal.md', '# Proposal\n')
    await writeRepoFile(root, 'openspec/changes/change-a/tasks.md', '# Tasks\n\n- [ ] 1.1 Later\n')
    await writeRepoFile(
      root,
      'openspec/changes/change-a/reviews/fresh.json',
      review({
        verdict: 'FINDINGS',
        findings: [{ class: 'missing-test', title: 'Still counted' }],
      }),
    )

    const digest = await digestOf(queryOf([], { listSessionsFails: true }), {
      repoRoot: root,
      until: CUTOFF,
    })
    expect(digest.findings.map((finding) => finding.class)).toEqual(['missing-test'])
    expect(digest.changes.map((change) => change.name)).toEqual(['change-a'])
    expect(digest.complete).toBe(false)
    expect(digest.gaps.join(' ')).toContain('session corpus is unreadable')
    expect(digest.sessions.unreadable).toBe(1)
    expect(digest.coverage.find((source) => source.source === 'sessions')).toMatchObject({
      examined: 0,
      empty: false,
      unreadable: 1,
    })
  })

  it('binds a checkpoint to a session, turn, and window and counts unbound records', async () => {
    const root = await tempRepo()
    const checkpoint = (fields: Record<string, unknown>): string =>
      `${JSON.stringify({
        outcome: 'continue',
        turn: 2,
        next: 'n',
        bottleneck: { action: 'lead_action', targets: ['scripts/x.ts'] },
        ...fields,
      })}\n`
    const since = CUTOFF - DAY
    await writeRepoFile(
      root,
      '.dsh/work-checkpoints/bound/1.json',
      checkpoint({ session: 'root', turn: 1, time: '2026-12-07T10:00:00.000Z' }),
    )
    // No session, an unread session, and a turn this window did not process
    // cannot bind.
    await writeRepoFile(root, '.dsh/work-checkpoints/no-session/1.json', checkpoint({}))
    await writeRepoFile(
      root,
      '.dsh/work-checkpoints/other-session/1.json',
      checkpoint({ session: 'elsewhere', time: PARSE_TIME }),
    )
    await writeRepoFile(
      root,
      '.dsh/work-checkpoints/old/1.json',
      checkpoint({ session: 'root', turn: 2, time: '2026-11-01T00:00:00.000Z' }),
    )

    const digest = await digestOf(
      queryOf([
        {
          record: record('root', root),
          snapshot: snapshot('root', [turnEnd(CUTOFF - 1 * HOUR)]),
        },
      ]),
      { repoRoot: root, since, until: CUTOFF },
    )
    expect(digest.checkpoints).toEqual([
      {
        session: 's1',
        outcome: 'continue',
        turn: 1,
        bottleneck: 'lead_action',
        remedy: 'scripts/x.ts',
      },
    ])
    expect(digest.coverage.find((source) => source.source === 'checkpoints')).toMatchObject({
      examined: 4,
      unbound: 3,
      unreadable: 0,
      empty: false,
    })
  })

  it('attributes a boundary checkpoint to the window that first processes its turn', async () => {
    const root = await tempRepo()
    const entry = {
      record: record('cross', root),
      snapshot: snapshot('cross', [turnStart(CUTOFF - 2 * HOUR), turnEnd(CUTOFF + 1)]),
    }
    // The checkpoint is created before the boundary; its turn ends just after it.
    await writeRepoFile(
      root,
      '.dsh/work-checkpoints/cross/1.json',
      `${JSON.stringify({
        session: 'cross',
        turn: 1,
        outcome: 'continue',
        time: new Date(CUTOFF - HOUR).toISOString(),
        bottleneck: { action: 'lead_action', targets: ['scripts/x.ts'] },
      })}\n`,
    )

    const first = await digestOf(queryOf([entry]), { repoRoot: root, until: CUTOFF })
    expect(first.sessions.excludedTooRecent).toBe(1)
    expect(first.checkpoints).toEqual([])

    const second = await digestOf(queryOf([entry]), {
      repoRoot: root,
      since: CUTOFF,
      until: CUTOFF + 7 * DAY,
    })
    expect(second.checkpoints).toHaveLength(1)
    expect(second.checkpoints[0]).toMatchObject({ session: 's1', turn: 1 })
  })

  it('does not repeat a checkpoint after its turn was processed in an earlier window', async () => {
    const root = await tempRepo()
    const checkpoint = (turn: number): string =>
      `${JSON.stringify({
        session: 'root',
        turn,
        outcome: 'continue',
        time: new Date(CUTOFF - HOUR).toISOString(),
        bottleneck: { action: 'lead_action', targets: ['scripts/x.ts'] },
      })}\n`
    await writeRepoFile(root, '.dsh/work-checkpoints/root/1.json', checkpoint(1))
    const firstEntry = {
      record: record('root', root),
      snapshot: snapshot('root', [turnStart(CUTOFF - 3 * HOUR), turnEnd(CUTOFF - HOUR)]),
    }
    const first = await collectEvidence(queryOf([firstEntry]), { repoRoot: root, until: CUTOFF })
    expect(first.digest.checkpoints).toHaveLength(1)

    await writeRepoFile(root, '.dsh/work-checkpoints/root/2.json', checkpoint(2))
    const secondEntry = {
      record: record('root', root),
      snapshot: snapshot('root', [
        turnStart(CUTOFF - 3 * HOUR),
        turnEnd(CUTOFF - HOUR),
        event('turn/start', CUTOFF + HOUR, { turn: 2 }),
        event('turn/end', CUTOFF + 2 * HOUR, { turn: 2, reason: { kind: 'completed' } }),
      ]),
    }
    const second = await collectEvidence(queryOf([secondEntry]), {
      repoRoot: root,
      since: CUTOFF,
      until: CUTOFF + 7 * DAY,
      processed: first.processed,
    })
    // The first turn was already processed; only the new turn contributes.
    expect(second.digest.checkpoints.map((entry) => entry.turn)).toEqual([2])
  })

  it('keeps the readable sources when a record directory cannot be read', async () => {
    const root = await tempRepo()
    // A file where a directory is expected makes readdir fail with ENOTDIR.
    await writeRepoFile(root, '.dsh/workflows/records', 'not a directory')
    await writeRepoFile(root, '.dsh/work-checkpoints', 'not a directory')
    await writeRepoFile(
      root,
      'openspec/changes/change-a/reviews/t1.json',
      review({
        verdict: 'FINDINGS',
        findings: [{ class: 'missing-test', title: 'Still seen' }],
      }),
    )

    const digest = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    expect(digest.findings.map((finding) => finding.class)).toEqual(['missing-test'])
    expect(digest.changes.map((change) => change.name)).toEqual(['change-a'])
    expect(digest.complete).toBe(false)
    expect(digest.gaps.join(' ')).toContain('workflow review record directory is unreadable')
    expect(digest.gaps.join(' ')).toContain('checkpoint record directory is unreadable')
    expect(
      digest.coverage.find((source) => source.source === 'reviews')?.unreadable,
    ).toBeGreaterThan(0)
    expect(digest.coverage.find((source) => source.source === 'checkpoints')?.unreadable).toBe(1)
  })

  it('keeps bounded distinct finding examples with their evidence and fix', async () => {
    const root = await tempRepo()
    await writeRepoFile(
      root,
      'openspec/changes/change-a/reviews/examples.json',
      review({
        verdict: 'FINDINGS',
        findings: [
          { class: 'missing-test', title: 'A', evidence: 'EA', fix: 'FA' },
          { class: 'missing-test', title: 'B', evidence: 'EB', fix: 'FB' },
          { class: 'missing-test', title: 'A', evidence: 'EA', fix: 'FA' },
          { class: 'missing-test', title: 'C', evidence: 'EC', fix: 'FC' },
          { class: 'missing-test', title: 'D', evidence: 'ED', fix: 'FD' },
        ],
      }),
    )

    const digest = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    const finding = digest.findings[0]
    expect(finding?.count).toBe(5)
    expect(finding?.examples).toEqual([
      { change: 'change-a', title: 'A', evidence: 'EA', fix: 'FA' },
      { change: 'change-a', title: 'B', evidence: 'EB', fix: 'FB' },
      { change: 'change-a', title: 'C', evidence: 'EC', fix: 'FC' },
    ])
    // The dropped distinct example could be the only repeat evidence, so the
    // window cannot support a quiet close.
    expect(digest.complete).toBe(false)
    expect(digest.gaps.join(' ')).toContain('dropped from their class')
  })

  it('does not let the evidence bound merge findings that differ after it', async () => {
    const root = await tempRepo()
    const prefix = 'The same finding text up to the detail bound '.padEnd(210, 'x')
    await writeRepoFile(
      root,
      'openspec/changes/change-a/reviews/prefix.json',
      review({
        verdict: 'FINDINGS',
        findings: [
          {
            class: 'missing-test',
            title: 'A shared prefix',
            evidence: `${prefix} then the first defect.`,
            fix: 'Same fix.',
          },
          {
            class: 'missing-test',
            title: 'A shared prefix',
            evidence: `${prefix} then the renewed defect.`,
            fix: 'Same fix.',
          },
        ],
      }),
    )

    const digest = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    const finding = digest.findings[0]
    // Deduplication happens on the full source text, so both findings count and
    // both examples survive; bounding makes them indistinguishable, which is a
    // coverage gap rather than a merged repeat.
    expect(finding?.count).toBe(2)
    expect(finding?.examples).toHaveLength(2)
    expect(digest.complete).toBe(false)
    expect(digest.gaps.join(' ')).toContain('indistinguishable after bounding')
  })

  it('marks the window incomplete when one finding field is truncated', async () => {
    const root = await tempRepo()
    const file = 'openspec/changes/change-a/reviews/long.json'
    // The repeat is named past the 200-character evidence bound, so one example
    // alone loses it. Comparing two examples can never see that loss.
    const evidence = `${'irrelevant detail '.repeat(11)}the open repeat is missing its test`
    await writeRepoFile(
      root,
      file,
      review({
        verdict: 'FINDINGS',
        findings: [
          { class: 'missing-test', title: 'One long example', evidence, fix: 'Add the test' },
        ],
      }),
    )

    const digest = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    expect(digest.findings[0]?.examples[0]?.evidence?.endsWith('…')).toBe(true)
    expect(digest.complete).toBe(false)
    expect(digest.gaps.join(' ')).toContain('truncated')

    // The same finding inside the bound leaves the window complete, so the gap
    // is the truncation and not the finding itself.
    await writeRepoFile(
      root,
      file,
      review({
        verdict: 'FINDINGS',
        findings: [
          {
            class: 'missing-test',
            title: 'One long example',
            evidence: 'the open repeat is missing its test',
            fix: 'Add the test',
          },
        ],
      }),
    )
    const short = await digestOf(queryOf([]), { repoRoot: root, until: CUTOFF })
    expect(short.complete).toBe(true)
    expect(short.gaps).toEqual([])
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
    const digest = await digestOf(query, { repoRoot: root, until: CUTOFF })
    expect(query.snapshotReads).toHaveLength(40)
    expect(query.maxConcurrentReads).toBe(2)
    expect(digest.sessions.read).toBe(40)
  })

  it('keeps the combined digest inside 32 KiB and reports omitted examples', async () => {
    const root = await tempRepo()
    const longText = 'A repeated owner correction about the same wasted rewrite. '.repeat(10)
    const entries = Array.from({ length: 10 }, (_, session) => ({
      record: record(`s${String(session)}`, root),
      snapshot: snapshot(`s${String(session)}`, [
        ...Array.from({ length: 60 }, (_, index) =>
          userMessage(`${String(index)} ${longText}`, CUTOFF - (index + 2) * MINUTE),
        ),
        turnEnd(CUTOFF - MINUTE),
      ]),
    }))
    const evidence = await collectEvidence(queryOf(entries), { repoRoot: root, until: CUTOFF })
    const digest = evidence.digest
    // The bound is measured on the exact indented JSON the tool returns.
    const returned = serializeDigest(digest)
    expect(returned.startsWith('{\n')).toBe(true)
    expect(Buffer.byteLength(returned, 'utf8')).toBeLessThanOrEqual(DIGEST_MAX_BYTES)
    expect(digest.omitted.ownerFeedback).toBeGreaterThan(0)
    expect(digest.coverage.find((source) => source.source === 'sessions')?.omitted).toBeGreaterThan(
      0,
    )
    expect(digest.ownerFeedback.length).toBeLessThan(600)
    // Positions stay outside the bounded digest; only examined sessions appear.
    expect(Object.keys(evidence.processed)).toHaveLength(10)
    expect(returned).not.toContain('"processed"')
    // A dropped example could have been the recurrence that keeps a quiet window
    // open, so the window is not complete even though every source was readable.
    expect(digest.complete).toBe(false)
    expect(digest.gaps.join(' ')).toContain('fresh observation(s) were dropped')
  })

  it('marks the window incomplete only when a fresh observation was dropped', async () => {
    const archivedRoot = await tempRepo()
    for (let index = 0; index < 40; index += 1) {
      await writeRepoFile(
        archivedRoot,
        `openspec/changes/archive/2026-11-01-old-${String(index)}/proposal.md`,
        `# Proposal\n\nFixes #${String(index + 1)}\n`,
      )
    }
    const archived = await digestOf(queryOf([]), {
      repoRoot: archivedRoot,
      until: CUTOFF,
      maxDigestBytes: 2200,
    })
    expect(archived.omitted.changes).toBeGreaterThan(0)
    expect(archived.complete).toBe(true)
    expect(archived.gaps).toEqual([])

    const activeRoot = await tempRepo()
    for (let index = 0; index < 40; index += 1) {
      await writeRepoFile(
        activeRoot,
        `openspec/changes/now-${String(index)}/proposal.md`,
        '# Proposal\n',
      )
    }
    const active = await digestOf(queryOf([]), {
      repoRoot: activeRoot,
      until: CUTOFF,
      maxDigestBytes: 2200,
    })
    expect(active.omitted.changes).toBeGreaterThan(0)
    expect(active.complete).toBe(false)
    expect(active.gaps.join(' ')).toContain('fresh observation(s) were dropped')
  })

  it('never returns a full transcript and truncates an oversized owner message', async () => {
    const root = await tempRepo()
    const fullText = `BEGIN ${'private detail '.repeat(500)}END`
    const digest = await digestOf(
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
    // Text past the excerpt bound could have been the only repeat evidence.
    expect(digest.complete).toBe(false)
    expect(digest.gaps.join(' ')).toContain('owner message(s) were truncated')
  })

  it('reports an unreadable snapshot as a gap instead of claiming quiet coverage', async () => {
    const root = await tempRepo()
    const digest = await digestOf(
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
