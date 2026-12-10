/**
 * Deterministic evidence collection for the session retrospective.
 *
 * The tool reduces completed repository sessions, review records, checkpoints,
 * and change artifacts into one JSON digest. It never returns a transcript: a
 * session contributes only bounded, redacted owner-message excerpts, counts, and
 * usage totals. The digest fields are:
 *
 * - `window` — frozen eligibility window (`from` absent on the first run);
 * - `complete` — whether every input source was fully readable and joinable;
 * - `coverage` — per source: examined, empty, missing, unreadable, omitted;
 * - `sessions` — selection counters, skipped inherited/processed events, usage;
 * - `ownerFeedback` — bounded direct-owner excerpts with an opaque session ref;
 * - `injectedMessages` — non-owner user messages, counted but never quoted;
 * - `findings` — review-finding classes with counts and one bounded example;
 * - `checkpoints` — outcome, bottleneck action, remedy targets, and turn;
 * - `changes` — active/archived changes with fixes, scope, review completeness;
 * - `processed` — session id to highest examined seq, for the next window;
 * - `omitted` — examples dropped by the 32 KiB bound, per list;
 * - `gaps` — concrete reasons the window cannot prove a quiet absence.
 *
 * Every read is sized before it is opened and every snapshot is reduced before
 * the next one starts, so no full transcript is retained.
 */

import type { Dirent } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {
  SessionEventRecord,
  SessionLogSnapshot,
  SessionRecord,
} from '@deepseek-ai/dsh-session-query'

/** The narrow part of `ctx.sessionQuery` the collector drives; tests fake it. */
export interface SessionQuery {
  listSessions(signal?: AbortSignal): Promise<SessionRecord[]>
  listEvents(sessionId: SessionId): Promise<SessionEventRecord[]>
  readSession(sessionId: SessionId): Promise<SessionLogSnapshot>
}

/** One digest source's explicit coverage. */
export interface SourceCoverage {
  readonly source: 'sessions' | 'reviews' | 'checkpoints' | 'changes'
  /** Items found and opened. */
  readonly examined: number
  /** No item existed at all. */
  readonly empty: boolean
  /** Expected items that are absent (a checked task with no review record). */
  readonly missing: number
  /** Present items that could not be read or parsed. */
  readonly unreadable: number
  /** Items withheld to keep the digest inside its bound. */
  readonly omitted: number
}

/** Selection counters for the session corpus. */
export interface SessionCoverage {
  readonly examined: number
  readonly sameWorkspace: number
  readonly eligible: number
  readonly read: number
  readonly excludedForeignCwd: number
  readonly excludedUnresolvedScope: number
  readonly excludedTooRecent: number
  readonly excludedBeforeWindow: number
  readonly excludedOpenTurn: number
  readonly unreadable: number
  readonly empty: number
  readonly inheritedEventsSkipped: number
  readonly processedEventsSkipped: number
  readonly usage?: { readonly sessions: number; readonly totalTokens: number }
}

/** One bounded direct-owner excerpt. */
export interface OwnerFeedback {
  readonly at: string
  /** Opaque per-run reference; the session id never rides an example. */
  readonly session: string
  readonly text: string
  readonly truncated?: true
}

/** One review-finding class and its occurrence count. */
export interface FindingClass {
  readonly class: string
  readonly count: number
  /** One bounded example title, never a full finding body. */
  readonly example?: string
}

/** One checkpoint's attributable facts. */
export interface CheckpointEvidence {
  readonly outcome: 'done' | 'continue'
  readonly turn: number
  readonly bottleneck?: string
  readonly remedy?: string
}

/** One change's context and review completeness. */
export interface ChangeEvidence {
  readonly name: string
  readonly state: 'active' | 'archived'
  readonly checkedTasks: number
  readonly reviewRecords: number
  readonly missingReviewRecords: number
  readonly fixes: readonly number[]
  /** Repository-relative paths the tasks name; active changes only. */
  readonly scope: readonly string[]
}

/** The complete bounded digest returned to the synthesizing agent. */
export interface EvidenceDigest {
  readonly window: { readonly from: string | null; readonly to: string; readonly firstRun: boolean }
  readonly complete: boolean
  readonly coverage: readonly SourceCoverage[]
  readonly sessions: SessionCoverage
  readonly ownerFeedback: readonly OwnerFeedback[]
  readonly injectedMessages: number
  readonly findings: readonly FindingClass[]
  readonly checkpoints: readonly CheckpointEvidence[]
  readonly changes: readonly ChangeEvidence[]
  readonly processed: Readonly<Record<string, number>>
  readonly omitted: {
    readonly ownerFeedback: number
    readonly findings: number
    readonly checkpoints: number
    readonly changes: number
  }
  readonly gaps: readonly string[]
}

/** Inputs that define one collection run. */
export interface EvidenceOptions {
  /** Absolute repository checkout the records are read from. */
  readonly repoRoot: string
  /** Exclusive upper cutoff in epoch milliseconds. */
  readonly until: number
  /** Inclusive lower cutoff; absent covers retained history (first run). */
  readonly since?: number
  /** Highest already-examined seq per session id. */
  readonly processed?: Readonly<Record<string, number>>
  readonly maxDigestBytes?: number
}

/** Default combined serialized bound, in bytes. */
export const DIGEST_MAX_BYTES = 32 * 1024

/** Sessions opened per stable batch. */
const SESSION_BATCH = 16

/** Concurrent `readSession` calls inside one batch. */
const SNAPSHOT_CONCURRENCY = 2

/** Concurrent lightweight `listEvents` calls. */
const EVENT_CONCURRENCY = 8

/** Bound for one owner excerpt, in characters. */
const OWNER_EXCERPT_CHARS = 280

/** Bound for the example title of one finding class, in characters. */
const FINDING_EXAMPLE_CHARS = 160

/** Bound for one checkpoint remedy string, in characters. */
const REMEDY_CHARS = 160

/** A record file larger than this is counted as unreadable instead of parsed. */
const MAX_RECORD_BYTES = 512 * 1024

/** Depth bound for the recursive record walk. */
const MAX_WALK_DEPTH = 8

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function bound(value: string, max: number): { text: string; truncated: boolean } {
  const collapsed = value.trim()
  if (collapsed.length <= max) return { text: collapsed, truncated: false }
  return { text: `${collapsed.slice(0, max - 1)}…`, truncated: true }
}

/** Replace machine-rooted paths, and credential-shaped values, in one excerpt. */
function redactExcerpt(value: string, repoRoot: string): string {
  let output = value
  for (const variant of [repoRoot, repoRoot.replaceAll('\\', '/')]) {
    if (variant !== '') output = output.split(variant).join('<repo>')
  }
  return output
    .replace(
      /(?:^|[\s(])(?:[A-Za-z]:[\\/]|\/\/[^/\s]+\/|\/(?:home|Users|tmp|var|etc|opt)\/)\S*/gu,
      ' [path]',
    )
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/gu, '[redacted]')
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{8,}\b/gu, '[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/giu, 'Bearer [redacted]')
    .replace(/\b(?:api[_-]?key|token|secret|password)\s*[:=]\s*\S+/giu, '[redacted]')
}

/** Run up to `limit` operations at once, preserving input order. */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next
      next += 1
      const item = items[index]
      if (item === undefined) return
      results[index] = await run(item, index)
    }
  }
  const width = Math.max(1, Math.min(limit, items.length))
  await Promise.all(Array.from({ length: width }, worker))
  return results
}

/** Normalize one path for workspace comparison. */
function normalized(value: string): string {
  return value.trim().replaceAll('\\', '/').replace(/\/+$/u, '').toLowerCase()
}

/** Absolute path of one repository file. */
function repoPath(repoRoot: string, ...parts: string[]): string {
  return join(repoRoot, ...parts)
}

/** Directory entries, with an absent directory reported as empty. */
async function listDirectory(directory: string): Promise<string[]> {
  try {
    return await readdir(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/** Every `.json` file under one directory, in stable path order. */
async function listJsonFiles(root: string, relative = '', depth = 0): Promise<string[]> {
  if (depth > MAX_WALK_DEPTH) return []
  const directory = relative === '' ? root : join(root, relative)
  let entries: Dirent[]
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const files: string[] = []
  for (const entry of entries) {
    const child = relative === '' ? entry.name : `${relative}/${entry.name}`
    if (entry.isDirectory()) files.push(...(await listJsonFiles(root, child, depth + 1)))
    else if (entry.isFile() && entry.name.endsWith('.json')) files.push(child)
  }
  return files.sort()
}

/** Read one JSON record with a size cap; `undefined` means unreadable or absent. */
async function readJsonRecord(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size > MAX_RECORD_BYTES) return undefined
    const value: unknown = JSON.parse(await readFile(file, 'utf8'))
    return isRecord(value) ? value : undefined
  } catch {
    return undefined
  }
}

/** Whether every started turn ended; a settled session has no open turn. */
function settled(events: readonly SessionEventRecord[]): boolean {
  let open = 0
  for (const event of events) {
    if (event.type === 'turn/start') open += 1
    else if (event.type === 'turn/end') open = Math.max(0, open - 1)
  }
  return open === 0
}

/**
 * The workspace a session belongs to. An explicitly recorded cwd wins over
 * parentage; an absent cwd inherits the nearest ancestor's. A session with no
 * cwd anywhere is unresolved and reported separately.
 */
function resolvedWorkspace(
  record: SessionRecord,
  byId: ReadonlyMap<string, SessionRecord>,
  repoRoot: string,
): { foreign: boolean; unresolved: boolean } {
  const seen = new Set<string>()
  const root = normalized(repoRoot)
  let cursor: SessionRecord | undefined = record
  while (cursor !== undefined && !seen.has(String(cursor.header.id))) {
    seen.add(String(cursor.header.id))
    const raw = cursor.header.cwd
    if (typeof raw === 'string' && raw.trim() !== '') {
      const cwd = normalized(raw)
      return { foreign: cwd !== root && !cwd.startsWith(`${root}/`), unresolved: false }
    }
    const parent: SessionId | undefined = cursor.header.parentSession
    cursor = parent === undefined ? undefined : byId.get(String(parent))
  }
  return { foreign: false, unresolved: true }
}

/** One eligible session, with its selection facts. */
interface EligibleSession {
  readonly record: SessionRecord
  readonly last: number
}

/** Owner excerpts and usage reduced from one snapshot; the snapshot is dropped. */
interface ReducedSnapshot {
  readonly owner: OwnerFeedback[]
  readonly injected: number
  readonly usageTotal: number
  readonly usageRecorded: boolean
  readonly inheritedSkipped: number
  readonly processedSkipped: number
  readonly maxSeq: number
}

/** The text blocks of one user-message event. */
function userMessageText(data: Record<string, unknown>): string {
  if (!Array.isArray(data.content)) return ''
  return data.content
    .map((block) => (isRecord(block) && block.type === 'text' ? text(block.text) : undefined))
    .filter((value): value is string => value !== undefined)
    .join('\n')
    .trim()
}

/** Reduce one snapshot to bounded facts; no message body is retained whole. */
function reduceSnapshot(
  snapshot: SessionLogSnapshot,
  processedSeq: number,
  options: { repoRoot: string; ref: string },
): ReducedSnapshot {
  const inherited = Math.max(0, Math.trunc(Number(snapshot.inheritedEventCount)))
  const owner: OwnerFeedback[] = []
  let injected = 0
  let usageTotal = 0
  let usageRecorded = false
  let inheritedSkipped = 0
  let processedSkipped = 0
  let maxSeq = 0
  const events = snapshot.events
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    if (event === undefined) continue
    maxSeq = Math.max(maxSeq, event.seq)
    if (index < inherited) {
      inheritedSkipped += 1
      continue
    }
    if (event.seq <= processedSeq) {
      processedSkipped += 1
      continue
    }
    const data: Record<string, unknown> = isRecord(event.data)
      ? (event.data as Record<string, unknown>)
      : {}
    if (event.type === 'user/message') {
      const body = userMessageText(data)
      if (body === '') continue
      const source = isRecord(data.source) ? data.source : {}
      if (source.kind !== 'user') {
        injected += 1
        continue
      }
      const excerpt = bound(redactExcerpt(body, options.repoRoot), OWNER_EXCERPT_CHARS)
      owner.push({
        at: new Date(event.time).toISOString(),
        session: options.ref,
        text: excerpt.text,
        ...(excerpt.truncated ? { truncated: true as const } : {}),
      })
    } else if (event.type === 'assistant/message') {
      const usage = isRecord(data.usage) ? data.usage : undefined
      const total = usage === undefined ? undefined : number(usage.totalTokens)
      if (total !== undefined) {
        usageTotal += total
        usageRecorded = true
      }
    }
  }
  return {
    owner,
    injected,
    usageTotal,
    usageRecorded,
    inheritedSkipped,
    processedSkipped,
    maxSeq,
  }
}

/** Review finding classes the workflows engine emits; unknown classes stay bounded text. */
const FINDING_CLASS = /^[a-z][a-z0-9-]{0,40}$/u

/** One parsed review record, after validation and dedupe. */
interface ParsedReview {
  readonly identity: string
  readonly change: string
  readonly verdict: string
  readonly taskId?: string
  readonly findings: readonly { class: string; title?: string }[]
}

/** Parse one review record; a malformed record contributes nothing. */
function parseReview(record: Record<string, unknown>): ParsedReview | undefined {
  const rule = text(record.rule)
  const change = text(record.change)
  const verdict = text(record.verdict)
  if (rule === undefined || rule === '' || change === undefined || change === '') return undefined
  if (verdict !== 'PASS' && verdict !== 'FINDINGS' && verdict !== 'ERROR') return undefined
  if (!Array.isArray(record.findings)) return undefined
  const findings: { class: string; title?: string }[] = []
  for (const finding of record.findings) {
    if (!isRecord(finding)) continue
    const findingClass = text(finding.class)
    if (findingClass === undefined || !FINDING_CLASS.test(findingClass)) continue
    const title = text(finding.title)
    findings.push({ class: findingClass, ...(title === undefined ? {} : { title }) })
  }
  const digest = text(record.digest)
  const taskId = text(record.taskId)
  const section = text(record.section)
  return {
    identity: [rule, change, taskId ?? section ?? '', digest ?? ''].join('\u0000'),
    change,
    verdict,
    ...(taskId === undefined ? {} : { taskId }),
    findings,
  }
}

/** Review records, findings per class, and per-change review completeness. */
interface RecordFacts {
  readonly findings: FindingClass[]
  readonly reviews: SourceCoverage
  readonly changes: ChangeEvidence[]
  readonly changesCoverage: SourceCoverage
  readonly checkpoints: CheckpointEvidence[]
  readonly checkpointsCoverage: SourceCoverage
  readonly gaps: string[]
}

/** Review record times are compared only when the record carries a valid one. */
function reviewTime(record: Record<string, unknown>): number | undefined {
  const value = record.time
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isNaN(parsed) ? undefined : parsed
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Whether a record is fresh window evidence; an absent time stays retained context. */
function reviewInWindow(record: Record<string, unknown>, since?: number, until?: number): boolean {
  const time = reviewTime(record)
  if (time === undefined) return true
  if (since !== undefined && time < since) return false
  if (until !== undefined && time >= until) return false
  return true
}

/** Count checked tasks in a tasks.md body. */
function checkedTaskCount(tasks: string): number {
  let count = 0
  for (const line of tasks.split(/\r?\n/u)) {
    if (/^\s*- \[[xX]\] /u.test(line)) count += 1
  }
  return count
}

/** Repository-relative paths the tasks name in code spans. */
function taskScope(tasks: string): string[] {
  const paths = new Set<string>()
  for (const match of tasks.matchAll(/`([^`\n]+)`/gu)) {
    const value = match[1]?.trim() ?? ''
    if (value === '' || value.includes(' ') || value.length > 120) continue
    if (!/^(?:packages|scripts|docs|openspec|\.github|\.githooks)\//u.test(value)) continue
    if (value.includes('..') || value.includes('://')) continue
    paths.add(value)
  }
  return [...paths].sort()
}

/** The change directories an evidence run reads, active and archived. */
async function listChanges(
  repoRoot: string,
): Promise<Array<{ name: string; state: 'active' | 'archived'; directory: string }>> {
  const activeRoot = repoPath(repoRoot, 'openspec', 'changes')
  const active = (await listDirectory(activeRoot))
    .filter((name) => name !== 'archive' && !name.startsWith('.'))
    .sort()
  const archivedRoot = repoPath(activeRoot, 'archive')
  const archived = (await listDirectory(archivedRoot))
    .filter((name) => !name.startsWith('.'))
    .sort()
  return [
    ...active.map((name) => ({
      name,
      state: 'active' as const,
      directory: repoPath(activeRoot, name),
    })),
    ...archived.map((name) => ({
      name: name.replace(/^\d{4}-\d{2}-\d{2}-/u, ''),
      state: 'archived' as const,
      directory: repoPath(archivedRoot, name),
    })),
  ]
}

/** Read every review record, checkpoint, and change artifact the window covers. */
async function collectRecordFacts(
  repoRoot: string,
  since: number | undefined,
  until: number,
  gaps: string[],
): Promise<RecordFacts> {
  const reviewFiles: string[] = []
  for (const file of await listJsonFiles(repoPath(repoRoot, '.dsh', 'workflows', 'records'))) {
    reviewFiles.push(repoPath(repoRoot, '.dsh', 'workflows', 'records', file))
  }
  const changeDirectories = await listChanges(repoRoot)
  for (const change of changeDirectories) {
    for (const file of await listDirectory(join(change.directory, 'reviews'))) {
      if (file.endsWith('.json')) reviewFiles.push(join(change.directory, 'reviews', file))
    }
  }
  reviewFiles.sort()

  const parsed = new Map<string, ParsedReview>()
  const fresh: ParsedReview[] = []
  const freshIdentities = new Set<string>()
  let reviewsUnreadable = 0
  for (const file of reviewFiles) {
    const record = await readJsonRecord(file)
    if (record === undefined) {
      reviewsUnreadable += 1
      continue
    }
    const review = parseReview(record)
    if (review === undefined) {
      reviewsUnreadable += 1
      continue
    }
    parsed.set(review.identity, review)
    if (reviewInWindow(record, since, until) && !freshIdentities.has(review.identity)) {
      freshIdentities.add(review.identity)
      fresh.push(review)
    }
  }
  if (reviewsUnreadable > 0) {
    gaps.push(`${String(reviewsUnreadable)} review record(s) unreadable or malformed`)
  }

  const classCounts = new Map<string, { count: number; example?: string }>()
  for (const review of fresh) {
    for (const finding of review.findings) {
      const entry = classCounts.get(finding.class) ?? { count: 0 }
      entry.count += 1
      if (entry.example === undefined && finding.title !== undefined) {
        entry.example = bound(finding.title, FINDING_EXAMPLE_CHARS).text
      }
      classCounts.set(finding.class, entry)
    }
  }
  const findings = [...classCounts.entries()]
    .map(([name, entry]) => ({
      class: name,
      count: entry.count,
      ...(entry.example === undefined ? {} : { example: entry.example }),
    }))
    .sort((left, right) => right.count - left.count || left.class.localeCompare(right.class))

  const passTasksByChange = new Map<string, Set<string>>()
  for (const review of parsed.values()) {
    if (review.verdict !== 'PASS' || review.taskId === undefined) continue
    const set = passTasksByChange.get(review.change) ?? new Set<string>()
    set.add(review.taskId)
    passTasksByChange.set(review.change, set)
  }

  const changes: ChangeEvidence[] = []
  let changesUnreadable = 0
  let missingReviewRecords = 0
  for (const change of changeDirectories) {
    let tasks = ''
    try {
      tasks = await readFile(join(change.directory, 'tasks.md'), 'utf8')
    } catch {
      // A change without tasks contributes its name and state only.
    }
    let proposal = ''
    try {
      proposal = await readFile(join(change.directory, 'proposal.md'), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') changesUnreadable += 1
    }
    const checkedTasks = checkedTaskCount(tasks)
    const passed = passTasksByChange.get(change.name)?.size ?? 0
    // Completeness is expected of active work; an archived change keeps its
    // historical context and is not a window coverage gap.
    const missing = change.state === 'active' ? Math.max(0, checkedTasks - passed) : 0
    missingReviewRecords += missing
    const fixes = [...proposal.matchAll(/^Fixes #(\d+)$/gmu)].map((match) => Number(match[1]))
    changes.push({
      name: change.name,
      state: change.state,
      checkedTasks,
      reviewRecords: passed,
      missingReviewRecords: missing,
      fixes: [...new Set(fixes)].sort((left, right) => left - right),
      scope: change.state === 'active' ? taskScope(tasks) : [],
    })
  }
  if (missingReviewRecords > 0) {
    gaps.push(`${String(missingReviewRecords)} checked task(s) have no readable review record`)
  }

  const checkpoints: CheckpointEvidence[] = []
  let checkpointsUnreadable = 0
  for (const file of await listJsonFiles(repoPath(repoRoot, '.dsh', 'work-checkpoints'))) {
    const record = await readJsonRecord(repoPath(repoRoot, '.dsh', 'work-checkpoints', file))
    if (record === undefined) {
      checkpointsUnreadable += 1
      continue
    }
    const outcome = record.outcome
    const turn = number(record.turn)
    if ((outcome !== 'done' && outcome !== 'continue') || turn === undefined) {
      checkpointsUnreadable += 1
      continue
    }
    const bottleneck = isRecord(record.bottleneck) ? record.bottleneck : undefined
    const targets =
      bottleneck !== undefined && Array.isArray(bottleneck.targets)
        ? bottleneck.targets.filter((entry): entry is string => typeof entry === 'string')
        : []
    const action = text(bottleneck?.action)
    const remedy = targets.length === 0 ? undefined : bound(targets.join(', '), REMEDY_CHARS).text
    checkpoints.push({
      outcome,
      turn,
      ...(action === undefined ? {} : { bottleneck: action }),
      ...(remedy === undefined ? {} : { remedy }),
    })
  }
  if (checkpointsUnreadable > 0) {
    gaps.push(`${String(checkpointsUnreadable)} checkpoint record(s) unreadable`)
  }
  checkpoints.sort(
    (left, right) => left.turn - right.turn || left.outcome.localeCompare(right.outcome),
  )

  return {
    findings,
    reviews: {
      source: 'reviews',
      examined: reviewFiles.length,
      empty: reviewFiles.length === 0,
      missing: missingReviewRecords,
      unreadable: reviewsUnreadable,
      omitted: 0,
    },
    changes,
    changesCoverage: {
      source: 'changes',
      examined: changes.length,
      empty: changes.length === 0,
      missing: 0,
      unreadable: changesUnreadable,
      omitted: 0,
    },
    checkpoints,
    checkpointsCoverage: {
      source: 'checkpoints',
      examined: checkpoints.length + checkpointsUnreadable,
      empty: checkpoints.length === 0 && checkpointsUnreadable === 0,
      missing: 0,
      unreadable: checkpointsUnreadable,
      omitted: 0,
    },
    gaps,
  }
}

/** Serialized UTF-8 size of one digest candidate. */
function digestBytes(digest: EvidenceDigest): number {
  return Buffer.byteLength(JSON.stringify(digest), 'utf8')
}

/**
 * Add items one by one while the serialized digest stays inside the bound. The
 * reserve keeps room for the `omitted` counters, which grow as items are
 * dropped; coverage counters are written before any example is allocated.
 */
function fitItems<T>(
  digest: EvidenceDigest,
  target: T[],
  items: readonly T[],
  maxBytes: number,
): number {
  let omitted = 0
  for (const item of items) {
    target.push(item)
    if (digestBytes(digest) > maxBytes - 256) {
      target.pop()
      omitted += 1
    }
  }
  return omitted
}

/** Build one digest with explicit empty sources and a bounded example set. */
function assembleDigest(
  window: EvidenceDigest['window'],
  sessions: SessionCoverage,
  reduced: { owner: OwnerFeedback[]; injected: number },
  facts: RecordFacts,
  processed: Record<string, number>,
  gaps: string[],
  maxBytes: number,
  sessionCoverage: SourceCoverage,
): EvidenceDigest {
  const ownerFeedback: OwnerFeedback[] = []
  const findings: FindingClass[] = []
  const checkpoints: CheckpointEvidence[] = []
  const changes: ChangeEvidence[] = []
  let base: EvidenceDigest = {
    window,
    complete: gaps.length === 0,
    coverage: [
      { ...sessionCoverage, omitted: 0 },
      { ...facts.reviews, omitted: 0 },
      { ...facts.checkpointsCoverage, omitted: 0 },
      { ...facts.changesCoverage, omitted: 0 },
    ],
    sessions,
    ownerFeedback,
    injectedMessages: reduced.injected,
    findings,
    checkpoints,
    changes,
    processed,
    omitted: { ownerFeedback: 0, findings: 0, checkpoints: 0, changes: 0 },
    gaps,
  }
  const ownerOmitted = fitItems(base, ownerFeedback, reduced.owner, maxBytes)
  const findingOmitted = fitItems(base, findings, facts.findings, maxBytes)
  const checkpointOmitted = fitItems(base, checkpoints, facts.checkpoints, maxBytes)
  const changeOmitted = fitItems(base, changes, facts.changes, maxBytes)
  base = {
    ...base,
    omitted: {
      ownerFeedback: ownerOmitted,
      findings: findingOmitted,
      checkpoints: checkpointOmitted,
      changes: changeOmitted,
    },
    coverage: [
      { ...sessionCoverage, omitted: ownerOmitted },
      { ...facts.reviews, omitted: findingOmitted },
      { ...facts.checkpointsCoverage, omitted: checkpointOmitted },
      { ...facts.changesCoverage, omitted: changeOmitted },
    ],
  }
  // The reserve is generous; a pathological gap list still must not cross the
  // hard bound, so drop trailing examples until it fits.
  const lists: Array<{ list: unknown[]; name: keyof EvidenceDigest['omitted'] }> = [
    { list: ownerFeedback, name: 'ownerFeedback' },
    { list: findings, name: 'findings' },
    { list: checkpoints, name: 'checkpoints' },
    { list: changes, name: 'changes' },
  ]
  while (digestBytes(base) > maxBytes) {
    const candidate = lists.find((entry) => entry.list.length > 0)
    if (candidate === undefined) break
    candidate.list.pop()
    base = {
      ...base,
      omitted: { ...base.omitted, [candidate.name]: base.omitted[candidate.name] + 1 },
    }
  }
  // `complete` was computed before the bound dropped examples. A dropped
  // observation could be the recurrence that keeps a quiet window from closing,
  // so the window is incomplete and names the gap.
  const dropped =
    base.omitted.ownerFeedback +
    base.omitted.findings +
    base.omitted.checkpoints +
    base.omitted.changes
  if (dropped === 0) return base
  return {
    ...base,
    complete: false,
    gaps: [
      ...base.gaps,
      `${String(dropped)} repeat-relevant example(s) were dropped to keep the digest inside its bound; the window cannot prove a quiet absence`,
    ],
  }
}

/** An empty digest used when the corpus itself cannot be listed. */
function unreadableCorpusDigest(
  window: EvidenceDigest['window'],
  maxBytes: number,
): EvidenceDigest {
  return assembleDigest(
    window,
    {
      examined: 0,
      sameWorkspace: 0,
      eligible: 0,
      read: 0,
      excludedForeignCwd: 0,
      excludedUnresolvedScope: 0,
      excludedTooRecent: 0,
      excludedBeforeWindow: 0,
      excludedOpenTurn: 0,
      unreadable: 1,
      empty: 0,
      inheritedEventsSkipped: 0,
      processedEventsSkipped: 0,
    },
    { owner: [], injected: 0 },
    {
      findings: [],
      reviews: {
        source: 'reviews',
        examined: 0,
        empty: true,
        missing: 0,
        unreadable: 0,
        omitted: 0,
      },
      changes: [],
      changesCoverage: {
        source: 'changes',
        examined: 0,
        empty: true,
        missing: 0,
        unreadable: 0,
        omitted: 0,
      },
      checkpoints: [],
      checkpointsCoverage: {
        source: 'checkpoints',
        examined: 0,
        empty: true,
        missing: 0,
        unreadable: 0,
        omitted: 0,
      },
      gaps: ['session corpus is unreadable; no window coverage can be established'],
    },
    {},
    ['session corpus is unreadable; no window coverage can be established'],
    maxBytes,
    {
      source: 'sessions',
      examined: 0,
      empty: true,
      missing: 0,
      unreadable: 1,
      omitted: 0,
    },
  )
}

/**
 * Collect one bounded evidence digest. The window is `[since, until)` over a
 * session's last activity; a complete session has no open turn, and an explicit
 * foreign cwd outranks its parent's workspace.
 */
export async function collectEvidence(
  query: SessionQuery,
  options: EvidenceOptions,
): Promise<EvidenceDigest> {
  if (!Number.isFinite(options.until)) throw new Error('session-retro: "until" is required')
  const maxBytes = options.maxDigestBytes ?? DIGEST_MAX_BYTES
  const window: EvidenceDigest['window'] = {
    from: options.since === undefined ? null : new Date(options.since).toISOString(),
    to: new Date(options.until).toISOString(),
    firstRun: options.since === undefined,
  }
  const gaps: string[] = []
  let records: SessionRecord[]
  try {
    records = await query.listSessions()
  } catch {
    return unreadableCorpusDigest(window, maxBytes)
  }
  const byId = new Map(records.map((record) => [String(record.header.id), record]))
  const sameWorkspace: SessionRecord[] = []
  let foreign = 0
  let unresolved = 0
  for (const record of records) {
    const resolved = resolvedWorkspace(record, byId, options.repoRoot)
    if (resolved.unresolved) {
      unresolved += 1
      continue
    }
    if (resolved.foreign) {
      foreign += 1
      continue
    }
    sameWorkspace.push(record)
  }
  if (unresolved > 0) {
    gaps.push(`${String(unresolved)} session(s) have no resolvable workspace`)
  }

  const eventReads = await mapLimit(sameWorkspace, EVENT_CONCURRENCY, async (record) => {
    try {
      return { record, events: await query.listEvents(record.header.id) }
    } catch {
      return { record, events: undefined }
    }
  })
  let unreadable = 0
  let empty = 0
  let tooRecent = 0
  let beforeWindow = 0
  let openTurn = 0
  const eligible: EligibleSession[] = []
  for (const entry of eventReads) {
    if (entry.events === undefined) {
      unreadable += 1
      continue
    }
    if (entry.events.length === 0) {
      empty += 1
      continue
    }
    const last = entry.events.reduce(
      (latest, event) => Math.max(event.time, latest),
      Number.NEGATIVE_INFINITY,
    )
    if (last >= options.until) {
      tooRecent += 1
      continue
    }
    if (options.since !== undefined && last < options.since) {
      beforeWindow += 1
      continue
    }
    if (!settled(entry.events)) {
      openTurn += 1
      continue
    }
    eligible.push({ record: entry.record, last })
  }
  eligible.sort(
    (left, right) =>
      left.last - right.last ||
      String(left.record.header.id).localeCompare(String(right.record.header.id)),
  )
  if (unreadable > 0) gaps.push(`${String(unreadable)} session event log(s) unreadable`)

  const owner: OwnerFeedback[] = []
  let injected = 0
  let usageSessions = 0
  let usageTokens = 0
  let inheritedSkipped = 0
  let processedSkipped = 0
  let read = 0
  const processed: Record<string, number> = { ...(options.processed ?? {}) }
  for (let start = 0; start < eligible.length; start += SESSION_BATCH) {
    const batch = eligible.slice(start, start + SESSION_BATCH)
    const snapshots = await mapLimit(batch, SNAPSHOT_CONCURRENCY, async (entry) => {
      try {
        return { entry, snapshot: await query.readSession(entry.record.header.id) }
      } catch {
        return { entry, snapshot: undefined }
      }
    })
    for (const result of snapshots) {
      if (result.snapshot === undefined) {
        unreadable += 1
        continue
      }
      read += 1
      const reduced = reduceSnapshot(
        result.snapshot,
        options.processed?.[String(result.entry.record.header.id)] ?? -1,
        { repoRoot: options.repoRoot, ref: `s${String(read)}` },
      )
      owner.push(...reduced.owner)
      injected += reduced.injected
      inheritedSkipped += reduced.inheritedSkipped
      processedSkipped += reduced.processedSkipped
      if (reduced.usageRecorded) {
        usageSessions += 1
        usageTokens += reduced.usageTotal
      }
      processed[String(result.entry.record.header.id)] = Math.max(
        processed[String(result.entry.record.header.id)] ?? 0,
        reduced.maxSeq,
      )
    }
  }
  if (unreadable > 0) gaps.push(`${String(unreadable)} session snapshot(s) unreadable`)
  owner.sort(
    (left, right) => left.at.localeCompare(right.at) || left.session.localeCompare(right.session),
  )

  const facts = await collectRecordFacts(options.repoRoot, options.since, options.until, gaps)
  const sessions: SessionCoverage = {
    examined: records.length,
    sameWorkspace: sameWorkspace.length,
    eligible: eligible.length,
    read,
    excludedForeignCwd: foreign,
    excludedUnresolvedScope: unresolved,
    excludedTooRecent: tooRecent,
    excludedBeforeWindow: beforeWindow,
    excludedOpenTurn: openTurn,
    unreadable,
    empty,
    inheritedEventsSkipped: inheritedSkipped,
    processedEventsSkipped: processedSkipped,
    ...(usageSessions === 0
      ? {}
      : { usage: { sessions: usageSessions, totalTokens: usageTokens } }),
  }
  return assembleDigest(window, sessions, { owner, injected }, facts, processed, gaps, maxBytes, {
    source: 'sessions',
    examined: records.length,
    empty: records.length === 0,
    missing: 0,
    unreadable,
    omitted: 0,
  })
}
