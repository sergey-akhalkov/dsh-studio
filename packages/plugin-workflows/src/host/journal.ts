import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  stat,
  truncate,
  unlink,
} from 'node:fs/promises'
import { join } from 'node:path'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { isInside } from './fs-change.js'
import { type PhaseSpan, sanitizePhaseSpans } from './phases.js'
import { redactPayload, redactValue } from './redact.js'

/**
 * Bounded per-session event journal: one JSONL line per observed process
 * event, an index of the session log rather than a copy of it. Everything here
 * is local scratch under `.dsh/workflows`; nothing is tracked.
 */

/** Record schema version; a reader ignores a line it does not understand. */
export const JOURNAL_VERSION = 1

/** Per-record cap: one record over this is summarized and marked truncated. */
export const MAX_RECORD_BYTES = 4096

/** Per-session cap before the current file rotates to `.1`. */
export const MAX_SESSION_BYTES = 5 * 1024 * 1024

/** Workspace cap across every session file; the oldest are pruned first. */
export const MAX_WORKSPACE_BYTES = 50 * 1024 * 1024

/** Workspace retention window. */
export const RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/** Characters one summary may spend before the record cap applies. */
export const MAX_SUMMARY_CHARS = 600

/** The directories the journal owns inside a session workspace. */
export function workflowsDirectory(workspace: string): string {
  return join(workspace, '.dsh', 'workflows')
}

export function eventsDirectory(workspace: string): string {
  return join(workflowsDirectory(workspace), 'events')
}

/**
 * A file name that is safe on every platform. Session ids are UUIDs, so the
 * substitution only matters for an unexpected id.
 */
export function sessionFileName(session: string): string {
  const safe = session.replace(/[^A-Za-z0-9._-]+/gu, '_').slice(0, 120)
  return safe === '' ? 'session' : safe
}

/** One trigger's stored evaluation; the Why-not view reads these rows. */
export interface TriggerEvaluationRecord {
  readonly id: string
  readonly matched: boolean
  readonly reason: string
  readonly path?: string
  readonly filter?: string
  readonly detail?: string
  /** The created run id for a run-created outcome. */
  readonly runId?: string
  /** Positive multiplicity of equivalent evaluations represented by this row; absent means one. */
  readonly count?: number
}

/** One journal record, as the read API and the Why-not view consume it. */
export interface JournalRecord {
  readonly v: number
  readonly at: number
  readonly session: string
  readonly turn?: number
  /** The turn's step number the record belongs to, when one does. */
  readonly step?: number
  readonly kind: string
  readonly subject: string
  readonly callId?: string
  readonly ok?: boolean
  readonly summary: string
  readonly bytes: number
  readonly truncated: boolean
  readonly triggers?: readonly TriggerEvaluationRecord[]
  /** Original evaluations omitted from bounded diagnostic details; absent means zero. */
  readonly omittedCount?: number
  /** Matched original evaluations among the omitted outcomes. */
  readonly omittedMatched?: number
  /** Paired phase marks of one step; never prompt text. */
  readonly phases?: readonly PhaseSpan[]
}

/** The fields a producer supplies; the journal stamps the rest. */
export interface JournalInput {
  readonly at: number
  readonly session: string
  readonly turn?: number
  /** The turn's step number the record belongs to, when one does. */
  readonly step?: number
  readonly kind: string
  readonly subject: string
  readonly callId?: string
  readonly ok?: boolean
  readonly summary: string
  readonly bytes: number
  readonly truncated: boolean
  readonly triggers?: readonly TriggerEvaluationRecord[]
  readonly phases?: readonly PhaseSpan[]
}

export type AppendResult = { readonly ok: true } | { readonly ok: false; readonly error: string }

/** One page of session records. `next` is absent on the last page. */
export interface JournalPage {
  readonly records: readonly JournalRecord[]
  readonly next?: string
}

/** One session file on disk, as retention sees it. */
export interface JournalFileInfo {
  readonly name: string
  readonly size: number
  readonly mtimeMs: number
}

export interface JournalOptions {
  readonly maxRecordBytes?: number
  readonly maxSessionBytes?: number
  readonly maxWorkspaceBytes?: number
  readonly retentionMs?: number
  readonly now?: () => number
  /** Test seam: write one complete line. */
  readonly writeLine?: (file: string, line: string) => Promise<void>
  readonly readText?: (file: string) => Promise<string>
  /** Test seam: truncate a file to a byte length. */
  readonly truncateFile?: (file: string, size: number) => Promise<void>
  /** Test seam: list the event directory. */
  readonly listFiles?: (directory: string) => Promise<JournalFileInfo[]>
  /** Test seam: one file's size and age, or undefined when absent. */
  readonly statFile?: (file: string) => Promise<{ size: number; mtimeMs: number } | undefined>
  readonly renameFile?: (from: string, to: string) => Promise<void>
  readonly removeFile?: (file: string) => Promise<void>
}

/** Event files and their single rotation. */
function isJournalFile(name: string): boolean {
  return /\.jsonl(?:\.1)?$/u.test(name)
}

async function listJournalFiles(directory: string): Promise<JournalFileInfo[]> {
  try {
    const names = await readdir(directory)
    const files = await Promise.all(
      names.filter(isJournalFile).map(async (name) => {
        const info = await stat(join(directory, name))
        return { name, size: info.size, mtimeMs: info.mtimeMs }
      }),
    )
    return files
  } catch {
    return []
  }
}

async function statJournalFile(
  file: string,
): Promise<{ size: number; mtimeMs: number } | undefined> {
  try {
    const info = await stat(file)
    return { size: info.size, mtimeMs: info.mtimeMs }
  } catch {
    return undefined
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface JournalMaintenance {
  readonly sizes: Map<string, number>
  total: number
  lastAt: number
}

/** The text a tool result carries, without any structured payload. */
export function toolResultText(result: ToolExecutionResult): string {
  if (result.isError) return result.error.message
  const parts: string[] = []
  for (const block of result.content) {
    if (block.type === 'text') parts.push(block.text)
  }
  return parts.join('\n')
}

/**
 * A short redacted summary and the original payload size. Redaction happens
 * before the cut, so truncating a private-key block can never leave its prefix;
 * over-long text is cut with a marker and the raw payload stays in the session
 * log.
 */
export function summarize(
  text: string,
  maxChars = MAX_SUMMARY_CHARS,
): { summary: string; bytes: number; truncated: boolean } {
  const redacted = redactPayload(text)
  const bytes = Buffer.byteLength(text, 'utf8')
  const oversized = bytes > MAX_RECORD_BYTES
  if (redacted.length <= maxChars) return { summary: redacted, bytes, truncated: oversized }
  return { summary: `${redacted.slice(0, maxChars - 1)}…`, bytes, truncated: true }
}

interface EvaluationGroup {
  readonly id: string
  readonly matched: boolean
  readonly reason: string
  readonly runId?: string
  count: number
  lastIndex: number
}

function positiveCount(value: number | undefined): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
}

function evaluationCount(evaluation: TriggerEvaluationRecord): number {
  return positiveCount(evaluation.count) || 1
}

/**
 * Aggregate equivalent evaluations without losing run links. Map insertion
 * keeps the original first-seen identity; sorting by the latest position keeps
 * the newest ordering after repeated outcomes merge into one row.
 */
function aggregateEvaluations(evaluations: readonly TriggerEvaluationRecord[]): EvaluationGroup[] {
  const groups = new Map<string, EvaluationGroup>()
  for (const [index, evaluation] of evaluations.entries()) {
    const key = JSON.stringify([
      evaluation.id,
      evaluation.matched,
      evaluation.reason,
      evaluation.runId === undefined ? null : evaluation.runId,
    ])
    const count = evaluationCount(evaluation)
    const existing = groups.get(key)
    if (existing !== undefined) {
      existing.count += count
      existing.lastIndex = index
      continue
    }
    groups.set(key, {
      id: evaluation.id,
      matched: evaluation.matched,
      reason: evaluation.reason,
      ...(evaluation.runId === undefined ? {} : { runId: evaluation.runId }),
      count,
      lastIndex: index,
    })
  }
  return [...groups.values()].sort((left, right) => left.lastIndex - right.lastIndex)
}

function groupRow(group: EvaluationGroup): TriggerEvaluationRecord {
  return {
    id: group.id,
    matched: group.matched,
    reason: group.reason,
    ...(group.runId === undefined ? {} : { runId: group.runId }),
    ...(group.count > 1 ? { count: group.count } : {}),
  }
}

function omitKeys<K extends keyof JournalRecord>(
  record: JournalRecord,
  keys: readonly K[],
): JournalRecord {
  const copy: Record<string, unknown> = { ...record }
  for (const key of keys) delete copy[key]
  return copy as unknown as JournalRecord
}

/** Keep the longest UTF-8 prefix that fits the raw byte budget. */
function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let result = ''
  let used = 0
  for (const character of text) {
    const size = Buffer.byteLength(character, 'utf8')
    if (used + size > maxBytes) break
    result += character
    used += size
  }
  return result
}

function ellipsizeToBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  if (maxBytes <= 0) return ''
  const ellipsis = '…'
  const ellipsisBytes = Buffer.byteLength(ellipsis, 'utf8')
  if (maxBytes <= ellipsisBytes) return truncateUtf8(text, maxBytes)
  return `${truncateUtf8(text, maxBytes - ellipsisBytes)}${ellipsis}`
}

/**
 * The longest ellipsized prefix of one string field that still leaves the
 * serialized record within the byte limit. Undefined means even the empty
 * field cannot fit and the optional property must be omitted.
 */
function boundedFieldValue(
  base: JournalRecord,
  field: 'session' | 'kind' | 'callId',
  original: string,
  fits: (value: JournalRecord) => boolean,
): string | undefined {
  if (!fits({ ...base, [field]: '' })) return undefined
  let low = 0
  let high = Buffer.byteLength(original, 'utf8')
  let best = ''
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    const value = ellipsizeToBytes(original, middle)
    if (fits({ ...base, [field]: value })) {
      best = value
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return best
}

/**
 * Final metadata fallback for records whose string metadata itself exceeds
 * the cap. Event identity gets priority, then callId/ok wherever they fit.
 */
function boundedMetadata(
  record: JournalRecord,
  fits: (value: JournalRecord) => boolean,
): JournalRecord {
  let candidate: JournalRecord = {
    ...omitKeys(record, ['triggers', 'phases']),
    subject: '…',
    summary: '',
    truncated: true,
  }
  if (fits(candidate)) return candidate
  const originalSession = candidate.session
  const originalKind = candidate.kind
  const originalCallId = candidate.callId
  const withoutCallId = omitKeys(candidate, ['callId'])
  if (fits(withoutCallId)) {
    if (originalCallId === undefined) return withoutCallId
    const callId = boundedFieldValue(withoutCallId, 'callId', originalCallId, fits)
    if (callId !== undefined) {
      candidate = { ...withoutCallId, callId }
      if (fits(candidate)) return candidate
    }
  }
  // Reserve a bounded callId slot before filling identity so a long callId is
  // not crowded out entirely by oversized session or kind metadata.
  const callIdReserve =
    originalCallId === undefined
      ? {}
      : {
          callId: ellipsizeToBytes(
            originalCallId,
            Math.min(Buffer.byteLength(originalCallId, 'utf8'), 64),
          ),
        }
  let template: JournalRecord = { ...withoutCallId, session: '', kind: '', ...callIdReserve }
  if (!fits(template)) {
    template = omitKeys(template, ['callId'])
    if (!fits(template)) {
      template = omitKeys(template, ['ok'])
      if (!fits(template)) {
        template = omitKeys(template, ['omittedCount', 'omittedMatched'])
        if (!fits(template)) template = omitKeys(template, ['turn', 'step'])
      }
    }
  }
  const sessionBytes = Buffer.byteLength(originalSession, 'utf8')
  const kindBytes = Buffer.byteLength(originalKind, 'utf8')
  const identityFor = (sessionCap: number, kindCap: number): JournalRecord => ({
    ...template,
    session: originalSession === '' ? '' : ellipsizeToBytes(originalSession, sessionCap),
    kind: originalKind === '' ? '' : ellipsizeToBytes(originalKind, kindCap),
  })
  let low = 0
  let high = Math.max(sessionBytes, kindBytes)
  let common = 0
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    if (fits(identityFor(middle, middle))) {
      common = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  let state = identityFor(common, common)
  if (!fits(state)) {
    // Only reachable for a byte cap too small to carry a valid record shape.
    return { ...template, session: '', kind: '' }
  }
  const session = boundedFieldValue({ ...state, session: '' }, 'session', originalSession, fits)
  if (session !== undefined) state = { ...state, session }
  const kind = boundedFieldValue({ ...state, kind: '' }, 'kind', originalKind, fits)
  if (kind !== undefined) state = { ...state, kind }
  if (originalCallId !== undefined) {
    const callId = boundedFieldValue(state, 'callId', originalCallId, fits)
    if (callId !== undefined) state = { ...state, callId }
  }
  return state
}

/**
 * Shrink one record until its JSON line fits the per-record cap. The summary
 * and then the subject are cut, optional evidence and phases are trimmed,
 * equivalent evaluations aggregate, and whole rows are omitted by priority.
 * Oversized metadata falls back to a bounded record that still fits the cap.
 */
export function capRecord(
  record: JournalRecord,
  maxBytes = MAX_RECORD_BYTES,
): { record: JournalRecord; truncated: boolean } {
  const fits = (value: JournalRecord): boolean =>
    Buffer.byteLength(JSON.stringify(value), 'utf8') <= maxBytes
  const restoreMetadata = (value: JournalRecord): JournalRecord => {
    const withBoth = { ...value, subject: record.subject, summary: record.summary }
    if (fits(withBoth)) return withBoth
    const withSubject = { ...value, subject: record.subject }
    if (fits(withSubject)) return withSubject
    // The tool name is more valuable than a partial summary: keep the full
    // subject and drop the summary before accepting an elided subject.
    const withEmptySummary = { ...withSubject, summary: '' }
    if (fits(withEmptySummary)) return withEmptySummary
    if (value.summary !== record.summary) {
      const withOriginalSummary = { ...value, summary: record.summary }
      if (fits(withOriginalSummary)) return withOriginalSummary
    }
    const withShortSubject = { ...value, summary: '' }
    if (fits(withShortSubject)) return withShortSubject
    return value
  }
  const accept = (value: JournalRecord): { record: JournalRecord; truncated: true } => ({
    record: restoreMetadata(value),
    truncated: true,
  })
  const acceptVariant = (value: JournalRecord): JournalRecord | undefined => {
    const restored = restoreMetadata(value)
    return fits(restored) ? restored : undefined
  }
  if (fits(record)) return { record, truncated: false }
  let candidate: JournalRecord = { ...record, truncated: true }
  const baseOmittedCount = positiveCount(record.omittedCount)
  const baseOmittedMatched = Math.min(baseOmittedCount, positiveCount(record.omittedMatched))
  const groups = record.triggers === undefined ? [] : aggregateEvaluations(record.triggers)
  const compactRows = groups.map(groupRow)
  if (compactRows.length > 0) {
    const compact = { ...candidate, triggers: compactRows }
    if (fits(compact)) return accept(compact)
  }
  for (const field of ['summary', 'subject'] as const) {
    let value = candidate[field]
    while (value.length > 0) {
      let shorter = value.slice(0, Math.floor(value.length / 2))
      if (/[\uD800-\uDBFF]$/u.test(shorter)) shorter = shorter.slice(0, -1)
      candidate = { ...candidate, [field]: `${shorter}…` }
      const compact = compactRows.length > 0 ? { ...candidate, triggers: compactRows } : candidate
      if (field === 'subject') {
        const restored = acceptVariant(compact)
        if (restored !== undefined) return { record: restored, truncated: true }
      } else if (fits(compact)) {
        return accept(compact)
      }
      value = shorter
    }
    candidate = { ...candidate, [field]: '…' }
    const compact = compactRows.length > 0 ? { ...candidate, triggers: compactRows } : candidate
    if (field === 'subject') {
      const restored = acceptVariant(compact)
      if (restored !== undefined) return { record: restored, truncated: true }
    } else if (fits(compact)) {
      return accept(compact)
    }
  }
  if (groups.length > 0) {
    // Aggregate and drop optional evidence before omitting whole rows.
    candidate = { ...candidate, triggers: compactRows }
    const restored = acceptVariant(candidate)
    if (restored !== undefined) return { record: restored, truncated: true }
  }
  // Timing pairs are the smallest field; trim from the tail before the record
  // falls back to its bare metadata, so a bounded trace never makes it throw.
  while ((candidate.phases?.length ?? 0) > 0) {
    const trimmed = (candidate.phases ?? []).slice(0, -1) as readonly PhaseSpan[]
    candidate =
      trimmed.length === 0
        ? (({ phases: _phases, ...rest }) => rest)(candidate)
        : { ...candidate, phases: trimmed }
    const restored = acceptVariant(candidate)
    if (restored !== undefined) return { record: restored, truncated: true }
  }
  if (groups.length > 0) {
    const totalCount = groups.reduce((sum, group) => sum + group.count, 0)
    const totalMatched = groups.reduce((sum, group) => sum + (group.matched ? group.count : 0), 0)
    const rowFor = (indices: readonly number[]): JournalRecord => {
      let keptCount = 0
      let keptMatched = 0
      const rows = indices
        .map((index) => groups[index])
        .filter((group): group is EvaluationGroup => group !== undefined)
        .sort((left, right) => left.lastIndex - right.lastIndex)
      for (const group of rows) {
        keptCount += group.count
        if (group.matched) keptMatched += group.count
      }
      const omittedCount = baseOmittedCount + (totalCount - keptCount)
      const omittedMatched = baseOmittedMatched + (totalMatched - keptMatched)
      return {
        ...omitKeys(candidate, ['triggers', 'omittedCount', 'omittedMatched']),
        ...(rows.length === 0 ? {} : { triggers: rows.map(groupRow) }),
        ...(omittedCount > 0 ? { omittedCount, omittedMatched } : {}),
      }
    }
    const tier = (group: EvaluationGroup): number =>
      group.runId !== undefined ? 0 : group.reason === 'error' ? 1 : 2
    const priority = groups
      .map((group, index) => ({ group, index }))
      .sort((left, right) => {
        const difference = tier(left.group) - tier(right.group)
        return difference !== 0 ? difference : left.group.lastIndex - right.group.lastIndex
      })
      .map(({ index }) => index)
    const kept: number[] = []
    for (const index of priority) {
      const next = [...kept, index]
      if (acceptVariant(rowFor(next)) !== undefined) kept.push(index)
    }
    const bounded = rowFor(kept)
    const restored = acceptVariant(bounded)
    if (restored !== undefined) return { record: restored, truncated: true }
    candidate = bounded
  }
  return accept(boundedMetadata(candidate, fits))
}

/**
 * Append-only JSONL journal. Writes are serialized per session file so record
 * order and line integrity survive concurrent events; a failed write returns a
 * result and never throws into the event dispatch path.
 */
export class Journal {
  private readonly maxRecordBytes: number
  private readonly maxSessionBytes: number
  private readonly maxWorkspaceBytes: number
  private readonly retentionMs: number
  private readonly now: () => number
  private readonly writeLine: (file: string, line: string) => Promise<void>
  private readonly readText: (file: string) => Promise<string>
  private readonly truncateFile: (file: string, size: number) => Promise<void>
  private readonly listFiles: (directory: string) => Promise<JournalFileInfo[]>
  private readonly statFile: (
    file: string,
  ) => Promise<{ size: number; mtimeMs: number } | undefined>
  private readonly renameFile: (from: string, to: string) => Promise<void>
  private readonly removeFile: (file: string) => Promise<void>
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly maintenance = new Map<string, JournalMaintenance>()
  /** Session files whose last append left a torn line that must be repaired. */
  private readonly repairNeeded = new Set<string>()
  /** Session files whose trailing boundary this instance has already validated. */
  private readonly verified = new Set<string>()

  constructor(options: JournalOptions = {}) {
    this.maxRecordBytes = options.maxRecordBytes ?? MAX_RECORD_BYTES
    this.maxSessionBytes = options.maxSessionBytes ?? MAX_SESSION_BYTES
    this.maxWorkspaceBytes = options.maxWorkspaceBytes ?? MAX_WORKSPACE_BYTES
    this.retentionMs = options.retentionMs ?? RETENTION_MS
    this.now = options.now ?? (() => Date.now())
    this.writeLine = options.writeLine ?? ((file, line) => appendFile(file, line, 'utf8'))
    this.readText = options.readText ?? ((file) => readFile(file, 'utf8'))
    this.truncateFile = options.truncateFile ?? ((file, size) => truncate(file, size))
    this.listFiles = options.listFiles ?? listJournalFiles
    this.statFile = options.statFile ?? statJournalFile
    this.renameFile = options.renameFile ?? ((from, to) => rename(from, to))
    this.removeFile = options.removeFile ?? ((file) => unlink(file))
  }

  /** Build the redacted, bounded record a producer's fields describe. */
  record(input: JournalInput): { record: JournalRecord; truncated: boolean } {
    const built: JournalRecord = {
      v: JOURNAL_VERSION,
      at: input.at,
      session: input.session,
      ...(input.turn === undefined ? {} : { turn: input.turn }),
      ...(input.step === undefined ? {} : { step: input.step }),
      kind: input.kind,
      subject: input.subject,
      ...(input.callId === undefined ? {} : { callId: input.callId }),
      ...(input.ok === undefined ? {} : { ok: input.ok }),
      summary: input.summary,
      bytes: input.bytes,
      // An oversized original payload is marked even when redaction replaced
      // its text with one marker and the stored line is short.
      truncated: input.truncated || input.bytes > this.maxRecordBytes,
      ...(input.triggers === undefined ? {} : { triggers: input.triggers }),
      ...(input.phases === undefined ? {} : { phases: sanitizePhaseSpans(input.phases) }),
    }
    // Whole-record redaction also covers any structured field a later producer
    // adds; a secret-named key never reaches the file even inside JSON text.
    const redacted = redactValue(built) as JournalRecord
    const capped = capRecord(redacted, this.maxRecordBytes)
    return { record: capped.record, truncated: capped.truncated || redacted.truncated }
  }

  /** Append one record; returns a result instead of throwing. */
  async append(workspace: string, record: JournalRecord): Promise<AppendResult> {
    const directory = eventsDirectory(workspace)
    const file = join(directory, `${sessionFileName(record.session)}.jsonl`)
    const line = `${JSON.stringify(record)}\n`
    // Writes and pruning are serialized per workspace, so a prune can never
    // overlap another append and two passes cannot both remove the same file.
    const previous = this.queues.get(directory) ?? Promise.resolve()
    // shortcut: one appendFile call is the atomic unit; a crash mid-write can
    // leave a torn final line, which the next append repairs.
    const write = previous.then(async () => {
      await mkdir(directory, { recursive: true })
      // Validate or repair this session file's trailing boundary before its
      // first append in this instance; a previous instance may have died, and
      // another session's append must never clear this file's repair state.
      if (this.repairNeeded.has(file) || !this.verified.has(file)) {
        await this.repairTail(file)
        this.repairNeeded.delete(file)
        this.verified.add(file)
      }
      try {
        await this.writeLine(file, line)
      } catch (error) {
        this.verified.delete(file)
        this.repairNeeded.add(file)
        throw error
      }
      // Rotation only after the record is durable, so a failed append can
      // never remove a readable record. Maintenance uses in-memory size
      // estimates; a full list/stat scan runs on the first append, when the
      // workspace cap is reached, and periodically for retention.
      // shortcut: cross-process workspace cap/age is refreshed on the periodic
      // scan, not on every append; upgrade to a shared journal index if strict
      // cross-process enforcement on each write is required.
      let state = this.maintenance.get(directory)
      const first = state === undefined
      if (state === undefined) {
        state = { sizes: new Map(), total: 0, lastAt: 0 }
        this.maintenance.set(directory, state)
      }
      if (first) {
        await this.prune(directory, state)
      } else {
        const added = Buffer.byteLength(line, 'utf8')
        state.sizes.set(file, (state.sizes.get(file) ?? 0) + added)
        state.total += added
      }
      await this.rotateIfNeeded(file, state).catch(() => undefined)
      if (
        !first &&
        (state.total > this.maxWorkspaceBytes ||
          this.now() - state.lastAt >= Math.min(this.retentionMs, 5_000))
      ) {
        await this.prune(directory, state)
      }
    })
    const settled = write.catch(() => undefined)
    this.queues.set(directory, settled)
    void settled.then(() => {
      if (this.queues.get(directory) === settled) this.queues.delete(directory)
    })
    try {
      await write
      return { ok: true }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  /** Drop only the torn suffix so every committed record stays readable. */
  private async repairTail(file: string): Promise<void> {
    let raw = ''
    try {
      raw = await this.readText(file)
    } catch (error) {
      // Only an absent file is a valid empty state; any other read failure
      // must fail the append and keep the repair pending.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    if (raw === '' || raw.endsWith('\n')) return
    const boundary = raw.lastIndexOf('\n')
    const keep = boundary === -1 ? '' : raw.slice(0, boundary + 1)
    await this.truncateFile(file, Buffer.byteLength(keep, 'utf8'))
  }

  /** Rotate the current file to `.1` once its estimated size exceeds the per-session cap. */
  private async rotateIfNeeded(file: string, state: JournalMaintenance): Promise<void> {
    const estimated = state.sizes.get(file) ?? 0
    const actual = await this.statFile(file)
    if (actual === undefined) return
    const size = actual.size
    state.total += size - estimated
    state.sizes.set(file, size)
    if (size <= this.maxSessionBytes) return
    const rotated = `${file}.1`
    const priorRotated = state.sizes.get(rotated)
    if (priorRotated !== undefined) state.total -= priorRotated
    await this.removeFile(rotated).catch(() => undefined)
    await this.renameFile(file, rotated)
    state.sizes.delete(rotated)
    state.sizes.set(rotated, size)
    state.sizes.set(file, 0)
  }

  /** Drop expired files, then the oldest files until the workspace cap holds. */
  private async prune(directory: string, state: JournalMaintenance): Promise<void> {
    try {
      for (;;) {
        const files = (await this.listFiles(directory)).filter((file) => isJournalFile(file.name))
        const cutoff = this.now() - this.retentionMs
        let removed = false
        for (const file of files) {
          if (file.mtimeMs >= cutoff) continue
          try {
            await this.removeFile(join(directory, file.name))
            removed = true
          } catch {
            // A file that another pass already removed is fine.
          }
        }
        let total = files
          .filter((file) => file.mtimeMs >= cutoff)
          .reduce((sum, file) => sum + file.size, 0)
        for (const file of [...files].sort((left, right) => left.mtimeMs - right.mtimeMs)) {
          if (total <= this.maxWorkspaceBytes) break
          try {
            await this.removeFile(join(directory, file.name))
            total -= file.size
            removed = true
          } catch {
            // Continue with the next-oldest file.
          }
        }
        if (!removed) {
          state.sizes.clear()
          state.total = 0
          for (const file of files) {
            state.sizes.set(join(directory, file.name), file.size)
            state.total += file.size
          }
          state.lastAt = this.now()
          return
        }
      }
    } catch {
      // Pruning never fails the append that triggered it.
    }
  }

  /** One page of a session's records; the rotation and current file are one log. */
  async read(workspace: string, session: string, cursor = 0, limit = 50): Promise<JournalPage> {
    const root = await realpath(workspace).catch(() => undefined)
    if (root === undefined) return { records: [] }
    const file = join(eventsDirectory(workspace), `${sessionFileName(session)}.jsonl`)
    const records: JournalRecord[] = []
    for (const candidate of [`${file}.1`, file]) {
      let raw = ''
      try {
        const target = await realpath(candidate)
        if (!isInside(root, target)) continue
        raw = await this.readText(target)
      } catch {
        continue
      }
      for (const line of raw.split('\n')) {
        if (line.trim() === '') continue
        try {
          const value = JSON.parse(line) as JournalRecord
          if (value.v !== JOURNAL_VERSION || typeof value.at !== 'number') continue
          records.push(value)
        } catch {
          // A torn or foreign line is not a record; the next line still is.
        }
      }
    }
    const start = Math.min(Math.max(0, cursor), records.length)
    const page = records.slice(start, start + limit)
    const next = start + page.length < records.length ? String(start + page.length) : undefined
    return { records: page, ...(next === undefined ? {} : { next }) }
  }

  /** The clock this journal stamps when a producer does not. */
  time(): number {
    return this.now()
  }
}
