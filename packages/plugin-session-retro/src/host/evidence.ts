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
 * - `coverage` — per source: examined, empty, missing, unreadable, omitted, plus
 *   unbound checkpoints and undated review records;
 * - `sessions` — selection counters, skipped inherited/processed events, usage;
 * - `ownerFeedback` — bounded direct-owner excerpts with an opaque session ref;
 * - `injectedMessages` — non-owner user messages, counted but never quoted;
 * - `toolErrors` — failed tool calls linked by call id, summarized per tool;
 * - `findings` — review-finding classes with counts and bounded distinct examples
 *   that carry the change and review phase;
 * - `checkpoints` — session ref, outcome, bottleneck action, remedy targets, turn;
 * - `changes` — active/archived changes with fixes, scope, review completeness;
 * - `omitted` — examples dropped by the 32 KiB bound, per list;
 * - `gaps` — concrete reasons the window cannot prove a quiet absence.
 *
 * The result also carries `processed`, the event positions the next run needs.
 * It is returned beside the digest and never counted inside its 32 KiB bound,
 * which is measured on the exact indented JSON string the tool returns.
 *
 * Every read is sized before it is opened and every snapshot is reduced inside
 * the read handler, so no full transcript is retained.
 */

import { createHash } from 'node:crypto'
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
  /** Checkpoint records that cannot be bound to a session, turn, and window. */
  readonly unbound?: number
  /** Review records without a usable time; a session-bound one is attributed to its window. */
  readonly undated?: number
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

/** One bounded review-finding example with its evidence, fix, and origin. */
export interface FindingExample {
  readonly change: string
  readonly phase?: string
  readonly title?: string
  readonly evidence?: string
  readonly fix?: string
}

/** One review-finding class and its occurrence count. */
export interface FindingClass {
  readonly class: string
  readonly count: number
  /** Bounded, distinct examples; never a full finding body. */
  readonly examples: readonly FindingExample[]
}

/** Failed tool calls, linked by call id and summarized per tool. */
export interface ToolErrorSummary {
  readonly total: number
  /** Bounded per-tool counts, sorted by count then name. */
  readonly byTool: ReadonlyArray<{ readonly tool: string; readonly count: number }>
  /** Failures whose call id names no observed call. */
  readonly unattributed: number
}

/** One checkpoint's attributable facts. */
export interface CheckpointEvidence {
  /** Opaque per-run session reference, matching `ownerFeedback.session`. */
  readonly session: string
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
  readonly toolErrors: ToolErrorSummary
  readonly findings: readonly FindingClass[]
  readonly checkpoints: readonly CheckpointEvidence[]
  readonly changes: readonly ChangeEvidence[]
  readonly omitted: {
    readonly ownerFeedback: number
    readonly findings: number
    readonly checkpoints: number
    readonly changes: number
  }
  readonly gaps: readonly string[]
}

/** One collection result: the bounded digest and the positions outside it. */
export interface Evidence {
  readonly digest: EvidenceDigest
  /** Session id to highest examined seq, for the plan; never part of the bound. */
  readonly processed: Readonly<Record<string, number>>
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

/** Bound for one example's evidence and fix, in characters each. */
const FINDING_DETAIL_CHARS = 200

/** Distinct examples kept per finding class. */
const FINDING_EXAMPLES_PER_CLASS = 3

/** Distinct tools named in the tool-error summary. */
const TOOL_ERROR_TOOLS = 8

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

/**
 * Whether the session's own turn events, after its inherited fork prefix, end
 * on a close. The inherited prefix belongs to the parent session; checking its
 * turn boundaries would mark a settled resumed session as open, or hide its own
 * open turn behind the prefix's balance. A session with no own completed turn
 * has not finished work of its own, so it is not eligible.
 */
function settledOwn(events: readonly { readonly type: string }[], inherited: number): boolean {
  let open = false
  let ended = false
  for (let index = Math.max(0, inherited); index < events.length; index += 1) {
    const type = events[index]?.type
    if (type === 'turn/start') open = true
    else if (type === 'turn/end') {
      open = false
      ended = true
    }
  }
  return ended && !open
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
  /** Turn numbers whose own `turn/end` this window examined for the first time. */
  readonly freshTurns: ReadonlySet<number>
  readonly toolErrors: ReadonlyMap<string, number>
  readonly unattributedToolErrors: number
  readonly maxSeq: number
}

/** The call identity and failure flag of one `tool/result` event. */
function toolResultFailure(data: Record<string, unknown>): { callId?: string; failed: boolean } {
  const message = isRecord(data.message) ? data.message : undefined
  const source = isRecord(message?.source) ? message.source : undefined
  const callId = text(source?.callId) ?? text(message?.toolCallId)
  if (!(message?.isError === true || data.error !== undefined)) return { failed: false }
  return { callId, failed: true }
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
  const freshTurns = new Set<number>()
  const toolErrors = new Map<string, number>()
  const calls = new Map<string, string>()
  let unattributedToolErrors = 0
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
    if (event.type === 'turn/end') {
      // A checkpoint belongs to the window that first processes the end of its
      // turn; the record's own time may sit on the other side of the boundary.
      const turn = number(data.turn)
      if (turn !== undefined && Number.isSafeInteger(turn)) freshTurns.add(turn)
    }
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
    } else if (event.type === 'tool/call') {
      const callId = text(data.callId)
      const tool = text(data.name)
      if (callId !== undefined && tool !== undefined) calls.set(callId, tool)
    } else if (event.type === 'tool/result') {
      const failure = toolResultFailure(data)
      if (!failure.failed) continue
      const tool = failure.callId === undefined ? undefined : calls.get(failure.callId)
      if (tool === undefined) unattributedToolErrors += 1
      else toolErrors.set(tool, (toolErrors.get(tool) ?? 0) + 1)
    }
  }
  return {
    owner,
    injected,
    usageTotal,
    usageRecorded,
    inheritedSkipped,
    processedSkipped,
    freshTurns,
    toolErrors,
    unattributedToolErrors,
    maxSeq,
  }
}

/** Review finding classes the workflows engine emits; unknown classes stay bounded text. */
const FINDING_CLASS = /^[a-z][a-z0-9-]{0,40}$/u

/** One parsed review record, after validation and dedupe. */
interface ParsedReview {
  readonly identity: string
  readonly change: string
  readonly phase?: string
  readonly verdict: string
  readonly taskId?: string
  /** The reviewed-inputs digest the record binds; a portable approval mirrors it. */
  readonly digest?: string
  /** The tasks a section review covered; every one of them was read. */
  readonly taskIds: readonly string[]
  readonly findings: readonly {
    class: string
    title?: string
    evidence?: string
    fix?: string
  }[]
}

/** Parse one review record; a malformed record contributes nothing. */
function parseReview(record: Record<string, unknown>): ParsedReview | undefined {
  const rule = text(record.rule)
  const change = text(record.change)
  const verdict = text(record.verdict)
  if (rule === undefined || rule === '' || change === undefined || change === '') return undefined
  if (verdict !== 'PASS' && verdict !== 'FINDINGS' && verdict !== 'ERROR') return undefined
  if (!Array.isArray(record.findings)) return undefined
  const findings: { class: string; title?: string; evidence?: string; fix?: string }[] = []
  for (const finding of record.findings) {
    if (!isRecord(finding)) continue
    const findingClass = text(finding.class)
    if (findingClass === undefined || !FINDING_CLASS.test(findingClass)) continue
    const title = text(finding.title)
    const evidence = text(finding.evidence)
    const fix = text(finding.fix)
    findings.push({
      class: findingClass,
      ...(title === undefined ? {} : { title }),
      ...(evidence === undefined ? {} : { evidence }),
      ...(fix === undefined ? {} : { fix }),
    })
  }
  const digest = text(record.digest)
  const taskId = text(record.taskId)
  const section = text(record.section)
  const phase = text(record.phase)
  const taskIds = Array.isArray(record.taskIds)
    ? record.taskIds.filter((entry): entry is string => typeof entry === 'string' && entry !== '')
    : []
  return {
    identity: [rule, change, taskId ?? section ?? '', phase ?? '', digest ?? ''].join('\u0000'),
    change,
    ...(phase === undefined ? {} : { phase }),
    verdict,
    ...(taskId === undefined ? {} : { taskId }),
    ...(digest === undefined ? {} : { digest }),
    taskIds,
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

/**
 * Whether a record is fresh window evidence. A record without a usable time
 * cannot be bound to any window: counting it as fresh in every window would
 * turn one observation into several independent recurrences.
 */
function reviewWindow(
  record: Record<string, unknown>,
  since?: number,
  until?: number,
): 'fresh' | 'stale' | 'undated' {
  const time = reviewTime(record)
  if (time === undefined) return 'undated'
  if (since !== undefined && time < since) return 'stale'
  if (until !== undefined && time >= until) return 'stale'
  return 'fresh'
}

/**
 * The checked task ids of a tasks.md body. The 16-hex id matches the workflows
 * engine's `taskIdOf`: sha256 of the whitespace-normalized numbered task text.
 */
function checkedTaskIds(tasks: string): string[] {
  const ids: string[] = []
  for (const match of tasks.matchAll(/^\s*-\s*\[[xX]\]\s+(\d+(?:\.\d+)*)\s+(\S.*?)\s*$/gmu)) {
    const body = (match[2] ?? '').replace(/\s+/gu, ' ').trim()
    ids.push(createHash('sha256').update(body).digest('hex').slice(0, 16))
  }
  return ids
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

/** One change directory, with where it lives and whether it is active. */
interface ChangeDirectory {
  readonly name: string
  readonly state: 'active' | 'archived'
  readonly directory: string
}

/**
 * The change directories an evidence run reads. A failed directory listing is
 * reported as a gap and keeps the other roots readable.
 */
async function listChanges(
  repoRoot: string,
  gaps: string[],
  onFailure: () => void,
): Promise<ChangeDirectory[]> {
  const activeRoot = repoPath(repoRoot, 'openspec', 'changes')
  const archivedRoot = repoPath(activeRoot, 'archive')
  const listing = async (directory: string, label: string): Promise<string[]> => {
    try {
      return await listDirectory(directory)
    } catch {
      onFailure()
      gaps.push(`${label} is unreadable`)
      return []
    }
  }
  const active = (await listing(activeRoot, 'the active change directory'))
    .filter((name) => name !== 'archive' && !name.startsWith('.'))
    .sort()
  const archived = (await listing(archivedRoot, 'the archived change directory'))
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

/** One review file and whether it is the full record or a portable approval. */
interface ReviewFile {
  readonly file: string
  /** `.dsh/workflows/records` holds the full review; a change's `reviews/` a gate approval. */
  readonly full: boolean
}

/** Read every review record, checkpoint, and change artifact the window covers. */
async function collectRecordFacts(
  repoRoot: string,
  since: number | undefined,
  until: number,
  gaps: string[],
  sessionRefs: ReadonlyMap<string, string>,
  firstProcessed: ReadonlySet<string>,
  freshTurns: ReadonlyMap<string, ReadonlySet<number>>,
): Promise<RecordFacts> {
  const recordsRoot = repoPath(repoRoot, '.dsh', 'workflows', 'records')
  const reviewFiles: ReviewFile[] = []
  let reviewsUnreadable = 0
  try {
    for (const file of await listJsonFiles(recordsRoot)) {
      reviewFiles.push({ file: join(recordsRoot, file), full: true })
    }
  } catch {
    reviewsUnreadable += 1
    gaps.push('the workflow review record directory is unreadable')
  }
  let changesDirectoriesUnreadable = 0
  const changeDirectories = await listChanges(repoRoot, gaps, () => {
    changesDirectoriesUnreadable += 1
  })
  for (const change of changeDirectories) {
    try {
      for (const file of await listDirectory(join(change.directory, 'reviews'))) {
        if (file.endsWith('.json')) {
          reviewFiles.push({ file: join(change.directory, 'reviews', file), full: false })
        }
      }
    } catch {
      reviewsUnreadable += 1
      gaps.push(`the review directory of change "${change.name}" is unreadable`)
    }
  }
  reviewFiles.sort((left, right) => left.file.localeCompare(right.file))

  const parsed = new Map<string, ParsedReview>()
  const fresh: ParsedReview[] = []
  const freshIdentities = new Set<string>()
  const freshFullReviews: ParsedReview[] = []
  const freshApprovals: ParsedReview[] = []
  const approvalIdentities = new Set<string>()
  let reviewsUndated = 0
  let undatedMayBelong = 0
  for (const entry of reviewFiles) {
    const record = await readJsonRecord(entry.file)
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
    const state = reviewWindow(record, since, until)
    if (state === 'stale') continue
    if (state === 'undated') {
      reviewsUndated += 1
      // A record without a time belongs to the window that first processed its
      // session. A resumed session is read again, and the same review must not
      // be counted in both windows. Any other undated record may also belong
      // here and cannot be proven either way, so the window is not quiet.
      const session = text(record.session)
      if (session !== undefined && sessionRefs.has(session) && !firstProcessed.has(session)) {
        continue
      }
      if (session === undefined || !sessionRefs.has(session)) {
        undatedMayBelong += 1
        continue
      }
    }
    // A failed attempt observed nothing, so it can never stand behind a gate
    // approval of the same digest.
    if (entry.full) {
      if (review.verdict !== 'ERROR') freshFullReviews.push(review)
    } else if (review.verdict === 'PASS' && !approvalIdentities.has(review.identity)) {
      approvalIdentities.add(review.identity)
      freshApprovals.push(review)
    }
    if (!freshIdentities.has(review.identity)) {
      freshIdentities.add(review.identity)
      fresh.push(review)
    }
  }
  if (reviewsUnreadable > 0) {
    gaps.push(`${String(reviewsUnreadable)} review record(s) unreadable or malformed`)
  }
  if (undatedMayBelong > 0) {
    gaps.push(
      `${String(undatedMayBelong)} review record(s) have no usable time and may belong to this window; the window cannot prove a quiet absence`,
    )
  }
  // A portable task approval is gate state, not a review observation. Each fresh
  // approval needs the successful full record of the same change and digest that
  // read its task: the record's own `taskId` for a task review, or the covered
  // `taskIds` of a section review. A full record for another task proves
  // nothing about this approval's task, and a failed retry proves nothing at all.
  const coversApproval = (full: ParsedReview, approval: ParsedReview): boolean => {
    const taskId = approval.taskId
    return (
      taskId !== undefined &&
      full.verdict === 'PASS' &&
      full.change === approval.change &&
      full.digest !== undefined &&
      full.digest === approval.digest &&
      (full.taskId === taskId || full.taskIds.includes(taskId))
    )
  }
  const unmatchedApprovals = freshApprovals.filter(
    (approval) => !freshFullReviews.some((full) => coversApproval(full, approval)),
  )
  if (unmatchedApprovals.length > 0) {
    gaps.push(
      `${String(unmatchedApprovals.length)} review record(s) are a portable approval only; the full review of the same change and digest is missing`,
    )
  }

  const classCounts = new Map<
    string,
    {
      count: number
      examples: FindingExample[]
      seen: Set<string>
      projected: Map<string, string>
    }
  >()
  let droppedExamples = 0
  let collapsedExamples = 0
  let truncatedExamples = 0
  for (const review of fresh) {
    for (const finding of review.findings) {
      const entry = classCounts.get(finding.class) ?? {
        count: 0,
        examples: [],
        seen: new Set<string>(),
        projected: new Map<string, string>(),
      }
      entry.count += 1
      // Deduplicate on the source fields, before bounding can collapse two
      // distinct findings into the same rendered text.
      const identity = [
        review.change,
        review.phase ?? '',
        (finding.title ?? '').trim(),
        (finding.evidence ?? '').trim(),
        (finding.fix ?? '').trim(),
      ].join('\u0000')
      // Bounding drops text per field, so a single example can lose the part
      // that named the recurrence; waiting for two identical bounded examples
      // misses that. Every cut field makes the window incomplete.
      const title =
        finding.title === undefined ? undefined : bound(finding.title, FINDING_EXAMPLE_CHARS)
      const evidence =
        finding.evidence === undefined ? undefined : bound(finding.evidence, FINDING_DETAIL_CHARS)
      const fix = finding.fix === undefined ? undefined : bound(finding.fix, FINDING_DETAIL_CHARS)
      const example: FindingExample = {
        change: review.change,
        ...(review.phase === undefined ? {} : { phase: review.phase }),
        ...(title === undefined ? {} : { title: title.text }),
        ...(evidence === undefined ? {} : { evidence: evidence.text }),
        ...(fix === undefined ? {} : { fix: fix.text }),
      }
      if (!entry.seen.has(identity)) {
        entry.seen.add(identity)
        if (title?.truncated === true || evidence?.truncated === true || fix?.truncated === true) {
          truncatedExamples += 1
        }
        // Two distinct findings that bound to the same visible example cannot
        // be told apart in the digest, so a possible repeat stays unproven.
        const projected = JSON.stringify([
          example.change,
          example.phase ?? '',
          example.title ?? '',
          example.evidence ?? '',
          example.fix ?? '',
        ])
        const previous = entry.projected.get(projected)
        if (previous !== undefined && previous !== identity) collapsedExamples += 1
        else entry.projected.set(projected, identity)
        if (entry.examples.length < FINDING_EXAMPLES_PER_CLASS) entry.examples.push(example)
        // A repeat that only the dropped example carried would stay invisible,
        // so a dropped distinct example makes the window incomplete.
        else droppedExamples += 1
      }
      classCounts.set(finding.class, entry)
    }
  }
  if (droppedExamples > 0) {
    gaps.push(
      `${String(droppedExamples)} distinct finding example(s) were dropped from their class; the window cannot prove a quiet absence`,
    )
  }
  if (collapsedExamples > 0) {
    gaps.push(
      `${String(collapsedExamples)} distinct finding example(s) became indistinguishable after bounding; the window cannot prove a quiet absence`,
    )
  }
  if (truncatedExamples > 0) {
    gaps.push(
      `${String(truncatedExamples)} finding example(s) were truncated; the window cannot prove a quiet absence`,
    )
  }
  const findings = [...classCounts.entries()]
    .map(([name, entry]) => ({
      class: name,
      count: entry.count,
      examples: entry.examples,
    }))
    .sort((left, right) => right.count - left.count || left.class.localeCompare(right.class))

  // Completeness counts readable review records; the verdict stays separate and
  // a failed review (ERROR) observed nothing. A section review names every task
  // it covered in `taskIds`, so one such record can cover several checked tasks.
  const reviewedTasksByChange = new Map<string, Set<string>>()
  for (const review of parsed.values()) {
    if (review.verdict === 'ERROR') continue
    const set = reviewedTasksByChange.get(review.change) ?? new Set<string>()
    if (review.taskId !== undefined) set.add(review.taskId)
    for (const id of review.taskIds) set.add(id)
    reviewedTasksByChange.set(review.change, set)
  }

  const changes: ChangeEvidence[] = []
  let changesUnreadable = changesDirectoriesUnreadable
  let missingReviewRecords = 0
  for (const change of changeDirectories) {
    let tasks = ''
    try {
      tasks = await readFile(join(change.directory, 'tasks.md'), 'utf8')
    } catch (error) {
      // A change without tasks contributes its name and state only; an unreadable
      // file leaves the task coverage unknown and is a gap.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') changesUnreadable += 1
    }
    let proposal = ''
    try {
      proposal = await readFile(join(change.directory, 'proposal.md'), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') changesUnreadable += 1
    }
    const checkedIds = checkedTaskIds(tasks)
    const reviewed = reviewedTasksByChange.get(change.name) ?? new Set<string>()
    // Completeness is expected of active work; an archived change keeps its
    // historical context and is not a window coverage gap. Comparing the current
    // checked ids with the reviewed task ids catches a stale record whose count
    // matches but whose tasks differ.
    const covered = checkedIds.filter((id) => reviewed.has(id)).length
    const missing = change.state === 'active' ? checkedIds.length - covered : 0
    missingReviewRecords += missing
    const fixes = [...proposal.matchAll(/^Fixes #(\d+)$/gmu)].map((match) => Number(match[1]))
    changes.push({
      name: change.name,
      state: change.state,
      checkedTasks: checkedIds.length,
      reviewRecords: covered,
      missingReviewRecords: missing,
      fixes: [...new Set(fixes)].sort((left, right) => left - right),
      scope: change.state === 'active' ? taskScope(tasks) : [],
    })
  }
  if (missingReviewRecords > 0) {
    gaps.push(`${String(missingReviewRecords)} checked task(s) have no readable review record`)
  }
  if (changesUnreadable > 0) {
    gaps.push(`${String(changesUnreadable)} change artifact(s) unreadable`)
  }

  const checkpoints: CheckpointEvidence[] = []
  let checkpointsUnreadable = 0
  let checkpointsUnbound = 0
  let checkpointUnboundInWindow = false
  let checkpointFiles: string[] = []
  try {
    checkpointFiles = await listJsonFiles(repoPath(repoRoot, '.dsh', 'work-checkpoints'))
  } catch {
    checkpointsUnreadable += 1
    gaps.push('the checkpoint record directory is unreadable')
  }
  for (const file of checkpointFiles) {
    const record = await readJsonRecord(repoPath(repoRoot, '.dsh', 'work-checkpoints', file))
    if (record === undefined) {
      checkpointsUnreadable += 1
      continue
    }
    const outcome = record.outcome
    if (outcome !== 'done' && outcome !== 'continue') {
      checkpointsUnreadable += 1
      continue
    }
    const turn = number(record.turn)
    const session = text(record.session)
    const ref = session === undefined ? undefined : sessionRefs.get(session)
    // A checkpoint belongs to the window that first processes the end of its
    // own turn. The record's own time may sit on either side of the boundary,
    // and turn numbers keep a turn processed in an earlier window from counting
    // again here.
    if (
      turn === undefined ||
      !Number.isSafeInteger(turn) ||
      turn < 1 ||
      ref === undefined ||
      session === undefined ||
      !freshTurns.get(session)?.has(turn)
    ) {
      checkpointsUnbound += 1
      // An unverifiable record that may belong to this window is a coverage gap:
      // its repeat evidence cannot be ruled out.
      const at = typeof record.time === 'string' ? Date.parse(record.time) : Number.NaN
      if (
        !Number.isFinite(at) ||
        ((since === undefined || at >= since) && at < until)
      ) {
        checkpointUnboundInWindow = true
      }
      continue
    }
    const bottleneck = isRecord(record.bottleneck) ? record.bottleneck : undefined
    const targets =
      bottleneck !== undefined && Array.isArray(bottleneck.targets)
        ? bottleneck.targets.filter((entry): entry is string => typeof entry === 'string')
        : []
    const action = text(bottleneck?.action)
    const bounded = targets.length === 0 ? undefined : bound(targets.join(', '), REMEDY_CHARS)
    if (bounded?.truncated === true) {
      gaps.push('a checkpoint remedy was truncated; its repeat evidence may be incomplete')
    }
    const remedy = bounded?.text
    checkpoints.push({
      session: ref,
      outcome,
      turn,
      ...(action === undefined ? {} : { bottleneck: action }),
      ...(remedy === undefined ? {} : { remedy }),
    })
  }
  if (checkpointsUnreadable > 0) {
    gaps.push(`${String(checkpointsUnreadable)} checkpoint record(s) unreadable`)
  }
  if (checkpointUnboundInWindow) {
    gaps.push('a checkpoint whose session or turn cannot be verified may belong to this window')
  }
  checkpoints.sort(
    (left, right) =>
      left.session.localeCompare(right.session) ||
      left.turn - right.turn ||
      left.outcome.localeCompare(right.outcome),
  )

  return {
    findings,
    reviews: {
      source: 'reviews',
      examined: reviewFiles.length,
      empty: reviewFiles.length === 0 && reviewsUnreadable === 0,
      missing: missingReviewRecords,
      unreadable: reviewsUnreadable,
      omitted: 0,
      ...(reviewsUndated === 0 ? {} : { undated: reviewsUndated }),
    },
    changes,
    changesCoverage: {
      source: 'changes',
      examined: changes.length,
      empty: changes.length === 0 && changesUnreadable === 0,
      missing: 0,
      unreadable: changesUnreadable,
      omitted: 0,
    },
    checkpoints,
    checkpointsCoverage: {
      source: 'checkpoints',
      examined: checkpoints.length + checkpointsUnreadable + checkpointsUnbound,
      empty: checkpoints.length === 0 && checkpointsUnreadable === 0 && checkpointsUnbound === 0,
      missing: 0,
      unreadable: checkpointsUnreadable,
      unbound: checkpointsUnbound,
      omitted: 0,
    },
    gaps,
  }
}

/** The exact string the evidence tool returns; the 32 KiB bound measures it. */
export function serializeDigest(digest: EvidenceDigest): string {
  return JSON.stringify(digest, null, 2)
}

/** Serialized UTF-8 size of one digest candidate, as the tool returns it. */
function digestBytes(digest: EvidenceDigest): number {
  return Buffer.byteLength(serializeDigest(digest), 'utf8')
}

/** One example list the bound may trim. */
interface DigestList {
  readonly list: unknown[]
  readonly name: keyof EvidenceDigest['omitted']
  readonly items: readonly unknown[]
  /** Whether dropping one item loses a fresh window observation. */
  readonly fresh: (item: unknown) => boolean
}

/** Every example list holds fresh observations except archived change context. */
function isFreshChange(item: unknown): boolean {
  return isRecord(item) && item.state === 'active'
}

/** A fresh-observation predicate that keeps every item. */
function fresh(): boolean {
  return true
}

/** The bounded tool-failure summary: total, top tools, and unlinked failures. */
function toolErrorSummary(
  byTool: ReadonlyMap<string, number>,
  unattributed: number,
): ToolErrorSummary {
  const tools = [...byTool.entries()].sort(
    (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
  )
  return {
    total: tools.reduce((sum, [, count]) => sum + count, unattributed),
    byTool: tools.slice(0, TOOL_ERROR_TOOLS).map(([tool, count]) => ({ tool, count })),
    unattributed,
  }
}

/** Build one digest with explicit empty sources and a bounded example set. */
function assembleDigest(
  window: EvidenceDigest['window'],
  sessions: SessionCoverage,
  reduced: { owner: OwnerFeedback[]; injected: number; toolErrors: ToolErrorSummary },
  facts: RecordFacts,
  gaps: string[],
  maxBytes: number,
  sessionCoverage: SourceCoverage,
): EvidenceDigest {
  const ownerFeedback: OwnerFeedback[] = []
  const findings: FindingClass[] = []
  const checkpoints: CheckpointEvidence[] = []
  const changes: ChangeEvidence[] = []
  const omitted = { ownerFeedback: 0, findings: 0, checkpoints: 0, changes: 0 }
  let freshDropped = 0
  const lists: DigestList[] = [
    { list: ownerFeedback, name: 'ownerFeedback', items: reduced.owner, fresh },
    { list: findings, name: 'findings', items: facts.findings, fresh },
    { list: checkpoints, name: 'checkpoints', items: facts.checkpoints, fresh },
    // Archived changes are retained context; trimming one is not a lost fresh
    // observation, so it never marks the window incomplete.
    { list: changes, name: 'changes', items: facts.changes, fresh: isFreshChange },
  ]
  const coveredErrorCount =
    reduced.toolErrors.unattributed +
    reduced.toolErrors.byTool.reduce((sum, entry) => sum + entry.count, 0)
  if (reduced.toolErrors.total > coveredErrorCount) {
    gaps.push('tool failure groups were truncated; a repeat may be hidden')
  }
  const build = (): EvidenceDigest => ({
    window,
    complete: gaps.length === 0 && freshDropped === 0,
    coverage: [
      { ...sessionCoverage, omitted: omitted.ownerFeedback },
      { ...facts.reviews, omitted: omitted.findings },
      { ...facts.checkpointsCoverage, omitted: omitted.checkpoints },
      { ...facts.changesCoverage, omitted: omitted.changes },
    ],
    sessions,
    ownerFeedback,
    injectedMessages: reduced.injected,
    toolErrors: reduced.toolErrors,
    findings,
    checkpoints,
    changes,
    omitted: { ...omitted },
    gaps:
      freshDropped === 0
        ? [...gaps]
        : [
            ...gaps,
            `${String(freshDropped)} fresh observation(s) were dropped to keep the digest inside its bound; the window cannot prove a quiet absence`,
          ],
  })
  // Allocate space in list order, measuring the exact returned string including
  // the omission counters that grow as items are dropped.
  for (const entry of lists) {
    for (const item of entry.items) {
      entry.list.push(item)
      if (digestBytes(build()) > maxBytes) {
        entry.list.pop()
        omitted[entry.name] += 1
        if (entry.fresh(item)) freshDropped += 1
      }
    }
  }
  // A counter update or the added gap line can push the digest back over the
  // bound; trim trailing examples until the final string fits.
  let digest = build()
  while (digestBytes(digest) > maxBytes) {
    const entry = lists.find((candidate) => candidate.list.length > 0)
    if (entry === undefined) break
    const item = entry.list.pop()
    omitted[entry.name] += 1
    if (item !== undefined && entry.fresh(item)) freshDropped += 1
    digest = build()
  }
  return digest
}

/**
 * Collect one bounded evidence digest and the event positions for the plan. The
 * window is `[since, until)` over a session's last activity; a complete session
 * has no open turn, and an explicit foreign cwd outranks its parent's workspace.
 */
export async function collectEvidence(
  query: SessionQuery,
  options: EvidenceOptions,
): Promise<Evidence> {
  if (!Number.isFinite(options.until)) throw new Error('session-retro: "until" is required')
  const maxBytes = options.maxDigestBytes ?? DIGEST_MAX_BYTES
  const window: EvidenceDigest['window'] = {
    from: options.since === undefined ? null : new Date(options.since).toISOString(),
    to: new Date(options.until).toISOString(),
    firstRun: options.since === undefined,
  }
  const gaps: string[] = []
  let records: SessionRecord[] = []
  let corpusUnreadable = false
  try {
    records = await query.listSessions()
  } catch {
    // The file sources are still readable; report the corpus gap and keep going.
    corpusUnreadable = true
    gaps.push('session corpus is unreadable; no session window coverage can be established')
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
  let eventsUnreadable = 0
  let empty = 0
  let tooRecent = 0
  let beforeWindow = 0
  let openTurn = 0
  const candidates: EligibleSession[] = []
  for (const entry of eventReads) {
    if (entry.events === undefined) {
      eventsUnreadable += 1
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
    // A seeded session's inherited prefix is only known from its snapshot, so
    // its own last turn is checked after the snapshot is read.
    if (entry.record.header.isSeeded !== true && !settledOwn(entry.events, 0)) {
      openTurn += 1
      continue
    }
    candidates.push({ record: entry.record, last })
  }
  candidates.sort(
    (left, right) =>
      left.last - right.last ||
      String(left.record.header.id).localeCompare(String(right.record.header.id)),
  )
  if (eventsUnreadable > 0) gaps.push(`${String(eventsUnreadable)} session event log(s) unreadable`)

  const owner: OwnerFeedback[] = []
  const toolErrors = new Map<string, number>()
  const sessionRefs = new Map<string, string>()
  /** Sessions this window read without any earlier processed position. */
  const firstProcessed = new Set<string>()
  const freshTurns = new Map<string, ReadonlySet<number>>()
  let unattributedToolErrors = 0
  let injected = 0
  let truncatedOwner = 0
  let usageSessions = 0
  let usageTokens = 0
  let inheritedSkipped = 0
  let processedSkipped = 0
  let read = 0
  let eligible = 0
  let snapshotsUnreadable = 0
  const processed: Record<string, number> = {}
  for (let start = 0; start < candidates.length; start += SESSION_BATCH) {
    const batch = candidates.slice(start, start + SESSION_BATCH)
    const reductions = await mapLimit(batch, SNAPSHOT_CONCURRENCY, async (entry, index) => {
      try {
        const snapshot = await query.readSession(entry.record.header.id)
        // Reduce inside the read handler so only the bounded facts, never the
        // full snapshots of a whole batch, stay in memory.
        const ref = `s${String(start + index + 1)}`
        const reduced = reduceSnapshot(
          snapshot,
          options.processed?.[String(entry.record.header.id)] ?? -1,
          { repoRoot: options.repoRoot, ref },
        )
        const settled = settledOwn(snapshot.events, snapshot.inheritedEventCount)
        return { entry, ref, reduced, settled }
      } catch {
        return { entry, reduced: undefined, settled: false }
      }
    })
    for (const result of reductions) {
      if (result.reduced === undefined) {
        snapshotsUnreadable += 1
        continue
      }
      read += 1
      if (!result.settled) {
        openTurn += 1
        continue
      }
      eligible += 1
      const sessionId = String(result.entry.record.header.id)
      sessionRefs.set(sessionId, result.ref)
      if (options.processed?.[sessionId] === undefined) firstProcessed.add(sessionId)
      freshTurns.set(sessionId, result.reduced.freshTurns)
      for (const entry of result.reduced.owner) {
        owner.push(entry)
        if (entry.truncated === true) truncatedOwner += 1
      }
      injected += result.reduced.injected
      inheritedSkipped += result.reduced.inheritedSkipped
      processedSkipped += result.reduced.processedSkipped
      for (const [tool, count] of result.reduced.toolErrors) {
        toolErrors.set(tool, (toolErrors.get(tool) ?? 0) + count)
      }
      unattributedToolErrors += result.reduced.unattributedToolErrors
      if (result.reduced.usageRecorded) {
        usageSessions += 1
        usageTokens += result.reduced.usageTotal
      }
      processed[sessionId] = Math.max(processed[sessionId] ?? 0, result.reduced.maxSeq)
    }
  }
  if (snapshotsUnreadable > 0) {
    gaps.push(`${String(snapshotsUnreadable)} session snapshot(s) unreadable`)
  }
  owner.sort(
    (left, right) => left.at.localeCompare(right.at) || left.session.localeCompare(right.session),
  )
  // A truncated excerpt loses text the digest cannot rule out as the only
  // evidence of a recurrence, so the window cannot establish a quiet absence.
  if (truncatedOwner > 0) {
    gaps.push(
      `${String(truncatedOwner)} owner message(s) were truncated; the window cannot prove a quiet absence`,
    )
  }

  const facts = await collectRecordFacts(
    options.repoRoot,
    options.since,
    options.until,
    gaps,
    sessionRefs,
    firstProcessed,
    freshTurns,
  )
  const unreadable = (corpusUnreadable ? 1 : 0) + eventsUnreadable + snapshotsUnreadable
  const sessions: SessionCoverage = {
    examined: records.length,
    sameWorkspace: sameWorkspace.length,
    eligible,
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
  const digest = assembleDigest(
    window,
    sessions,
    { owner, injected, toolErrors: toolErrorSummary(toolErrors, unattributedToolErrors) },
    facts,
    gaps,
    maxBytes,
    {
      source: 'sessions',
      examined: records.length,
      empty: records.length === 0 && !corpusUnreadable,
      missing: 0,
      unreadable,
      omitted: 0,
    },
  )
  return { digest, processed }
}
