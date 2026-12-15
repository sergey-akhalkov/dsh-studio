import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { BacklogConfig } from './config.js'
import {
  type FrozenPublicationIntent,
  PERFORMANCE_JOB,
  PERFORMANCE_LABEL,
  type PerformanceWindowRecord,
  type PerformanceWindowRequest,
  WINDOW_LABELS,
  type WindowFailure,
  type WindowLabel,
  type WindowResult,
  type WindowState,
} from './performance-contract.js'
import {
  type Recurrence,
  recurrenceOf,
  resolveWindowInstant,
  windowBounds,
} from './performance-evidence.js'
import {
  collapseWhitespace,
  performanceDraftLabelsConflict,
  publicationBodyDigest,
  publicationMetadataDigest,
} from './performance-publication.js'
import { fingerprintOf, reservedPublisherMarkerConflict } from './publisher.js'
import { backlogTaskMarker, registryIdOf } from './schedule.js'
import { readPublication, stateDirectory, withStateLock, writeJsonFile } from './state.js'

/** Default lease of one performance window claim (covers the 30-minute investigation budget). */
export const DEFAULT_WINDOW_LEASE_MS = 45 * 60_000

/** The single atomically replaced file carrying every discarded cursor mark. */
export function performanceDiscardFile(root: string): string {
  return join(performanceWindowDirectory(root), 'discarded.json')
}

const DISCARD_FILE = 'discarded.json'

/** The private directory of the performance window journal. */
export function performanceWindowDirectory(root: string): string {
  return join(stateDirectory(root), 'performance')
}

/** The filesystem-safe UTC key of one scheduled instant (`20261214T030000Z`). */
export function performanceWindowKey(instant: number): string {
  if (!Number.isFinite(instant)) throw new Error('performance window: invalid instant')
  const iso = new Date(instant).toISOString()
  return iso
    .replaceAll('-', '')
    .replaceAll(':', '')
    .replace(/\.\d{3}Z$/u, 'Z')
}

/** The private journal path of one window instant. */
export function performanceWindowFile(root: string, instant: number): string {
  return join(performanceWindowDirectory(root), `${performanceWindowKey(instant)}.json`)
}

function failure(reason: string, remedy: string): WindowFailure {
  return { ok: false, reason, remedy }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const WINDOW_STATES: ReadonlySet<string> = new Set([
  'claimed',
  'pending',
  'published',
  'quiet',
  'rejected',
  'discarded',
])

function parseWindowRecord(value: unknown, file: string): PerformanceWindowRecord {
  if (!isRecord(value)) {
    throw new Error(`performance window record "${file}" is not an object`)
  }
  if (typeof value.instant !== 'number' || !Number.isFinite(value.instant)) {
    throw new Error(`performance window record "${file}" has no finite instant`)
  }
  if (typeof value.state !== 'string' || !WINDOW_STATES.has(value.state)) {
    throw new Error(`performance window record "${file}" has an unknown state`)
  }
  if (value.outcome !== undefined) {
    if (
      typeof value.outcome !== 'string' ||
      !['published', 'quiet', 'pending', 'rejected'].includes(value.outcome)
    ) {
      throw new Error(`performance window record "${file}" has an unknown outcome`)
    }
  }
  return value as unknown as PerformanceWindowRecord
}

/** Read every window record sorted by scheduled instant; a corrupt one fails closed. */
export async function readPerformanceWindowRecords(
  root: string,
): Promise<readonly PerformanceWindowRecord[]> {
  let names: string[]
  try {
    names = await readdir(performanceWindowDirectory(root))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const records: PerformanceWindowRecord[] = []
  for (const name of names.sort()) {
    if (!name.endsWith('.json') || name === DISCARD_FILE) continue
    const file = join(performanceWindowDirectory(root), name)
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error(`performance window record "${basename(file)}" is not valid JSON`)
    }
    records.push(parseWindowRecord(parsed, basename(file)))
  }
  const discardFile = performanceDiscardFile(root)
  let discardText: string | undefined
  try {
    discardText = await readFile(discardFile, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (discardText !== undefined) {
    let parsed: unknown
    try {
      parsed = JSON.parse(discardText)
    } catch {
      throw new Error(`performance window record "${basename(discardFile)}" is not valid JSON`)
    }
    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.records)) {
      throw new Error(`performance window discard index "${basename(discardFile)}" is unreadable`)
    }
    for (const entry of parsed.records) {
      const mark = parseWindowRecord(entry, basename(discardFile))
      if (mark.state !== 'discarded') {
        throw new Error(`performance window discard index "${basename(discardFile)}" is unreadable`)
      }
      if (!records.some((record) => record.instant === mark.instant)) records.push(mark)
    }
  }
  return records.sort((left, right) => left.instant - right.instant)
}

function lockFile(root: string): string {
  return join(performanceWindowDirectory(root), '.state')
}

interface WindowContext {
  readonly checkoutPath: string
  readonly config: BacklogConfig
  readonly callerPrompt: string
  readonly boundRoot: string
  readonly now: number
  /** Session start time for window derivation; defaults to now. */
  readonly runStart?: number
  readonly callerSessionId?: string
  readonly confirmed?: (intent: FrozenPublicationIntent) => Promise<boolean>
}

interface Authorization {
  readonly job: { readonly enabled: boolean; readonly rrule: string }
  readonly recurrence: Recurrence
}

function authorize(context: WindowContext): Authorization | WindowFailure {
  const job = context.config.jobs.find((entry) => entry.id === PERFORMANCE_JOB)
  if (job === undefined || !job.enabled) {
    return failure(
      'disabled',
      `Enable the "${PERFORMANCE_JOB}" job in .dsh/backlog.json and run backlog_admin action "bootstrap"`,
    )
  }
  const expected = backlogTaskMarker(
    PERFORMANCE_JOB,
    context.checkoutPath,
    registryIdOf(context.boundRoot),
  )
  if (!context.callerPrompt.includes(expected)) {
    return failure(
      'caller',
      'Run this tool from the scheduled performance-tuning session in its automation checkout; an unbound session reads or writes no performance state',
    )
  }
  if (!Number.isFinite(context.now)) {
    return failure('clock', 'Retry with a valid Host clock')
  }
  const recurrence = recurrenceOf(job.rrule)
  if (recurrence === undefined) {
    return failure('recurrence', 'Use a daily UTC recurrence rule for the performance job')
  }
  return { job, recurrence }
}

/** Dates, versions, percentages, measured rates, and ranks make a title mutable. */
function hasMutableTitleToken(part: string): boolean {
  return (
    /\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b/u.test(part) ||
    /(?:^|[^a-z0-9])v?\d+\.\d+(?:\.\d+)*\b/iu.test(part) ||
    /\b\d+(?:\.\d+)?\s*%/u.test(part) ||
    /\b\d+(?:\.\d+)?\s*(?:milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|min|hours?|hrs?|h|days?|d|p\d{2}|samples?|observations?|runs?|trials?|measurements?|tasks?|reviews?)\b/iu.test(
      part,
    ) ||
    /#\d+\b/u.test(part) ||
    /\b(?:rank|ranks|top|no\.?|number)\s*#?-?\d+\b/iu.test(part) ||
    /\bv\d+(?:\.\d+)*\b/iu.test(part) ||
    /\b(?:19|20)\d{2}\b/u.test(part) ||
    /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}(?:,)?\s+\d{4}\b/iu.test(
      part,
    )
  )
}

function isValidIntent(value: unknown): value is FrozenPublicationIntent {
  if (!isRecord(value)) return false
  const window = value.window
  if (!isRecord(window)) return false
  if (
    typeof window.instant !== 'number' ||
    !Number.isFinite(window.instant) ||
    typeof window.from !== 'number' ||
    !Number.isFinite(window.from) ||
    typeof window.to !== 'number' ||
    !Number.isFinite(window.to) ||
    typeof window.label !== 'string' ||
    !(WINDOW_LABELS as readonly string[]).includes(window.label)
  ) {
    return false
  }
  const bounds = windowBounds(window.instant, window.label as WindowLabel)
  if (window.from !== bounds.from || window.to !== bounds.to) return false
  if (
    typeof value.mode !== 'string' ||
    !['confirmed', 'estimated', 'insufficient'].includes(value.mode)
  ) {
    return false
  }
  if (typeof value.type !== 'string' || !['optimization', 'measurement-gap'].includes(value.type)) {
    return false
  }
  if (typeof value.intent !== 'string' || !['create', 'comment', 'reopen'].includes(value.intent)) {
    return false
  }
  for (const key of [
    'candidateId',
    'title',
    'fingerprint',
    'occurrence',
    'runId',
    'bodyDigest',
    'metadataDigest',
  ] as const) {
    const field = value[key]
    if (typeof field !== 'string' || field.trim() === '') return false
  }
  const expectedPrefix =
    value.type === 'optimization' ? '[Performance][Optimize] ' : '[Performance][Measure] '
  const title = value.title
  const occurrence = value.occurrence
  const fingerprint = value.fingerprint
  const bodyDigest = value.bodyDigest
  const metadataDigest = value.metadataDigest
  if (typeof title !== 'string' || !title.startsWith(expectedPrefix)) return false
  if (title !== title.trim()) return false
  const rest = title.slice(expectedPrefix.length)
  const separator = rest.indexOf(' - ')
  if (separator <= 0) return false
  const titleComponent = rest.slice(0, separator)
  const titleMechanism = rest.slice(separator + 3)
  if (
    titleComponent === '' ||
    titleMechanism === '' ||
    titleComponent !== collapseWhitespace(titleComponent) ||
    titleMechanism !== collapseWhitespace(titleMechanism) ||
    rest.indexOf(' - ', separator + 3) !== -1 ||
    !/[a-z]/iu.test(titleComponent) ||
    !/[a-z]/iu.test(titleMechanism) ||
    hasMutableTitleToken(titleComponent) ||
    hasMutableTitleToken(titleMechanism)
  ) {
    return false
  }
  if (occurrence !== performanceWindowKey(window.instant)) return false
  if (typeof fingerprint !== 'string' || !/^[0-9a-f]{16}$/u.test(fingerprint)) return false
  if (fingerprint !== fingerprintOf(PERFORMANCE_JOB, title)) return false
  if (typeof bodyDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(bodyDigest)) return false
  if (typeof metadataDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(metadataDigest)) return false
  if (typeof value.body !== 'string' || value.body.trim() === '') return false
  if (publicationBodyDigest(value.body) !== bodyDigest) return false
  if (
    !Array.isArray(value.labels) ||
    value.labels.length === 0 ||
    value.labels.some(
      (label) => typeof label !== 'string' || label.trim() === '' || label !== label.trim(),
    )
  ) {
    return false
  }
  const labels = value.labels as readonly string[]
  if (!labels.includes(PERFORMANCE_LABEL)) return false
  if (
    labels.some((label) => label !== PERFORMANCE_LABEL && label.toLowerCase() === PERFORMANCE_LABEL)
  ) {
    return false
  }
  const expectedMetadata = publicationMetadataDigest({
    jobId: PERFORMANCE_JOB,
    title,
    labels,
    occurrence,
  })
  if (expectedMetadata !== metadataDigest) return false
  return true
}

function selectionBelongsToWindow(
  selection: FrozenPublicationIntent | undefined,
  instant: number,
): selection is FrozenPublicationIntent {
  return selection !== undefined && selection.window.instant === instant && isValidIntent(selection)
}

function sameIntent(left: FrozenPublicationIntent, right: FrozenPublicationIntent): boolean {
  return (
    left.window.instant === right.window.instant &&
    left.window.from === right.window.from &&
    left.window.to === right.window.to &&
    left.window.label === right.window.label &&
    left.mode === right.mode &&
    left.type === right.type &&
    left.candidateId === right.candidateId &&
    left.title === right.title &&
    left.fingerprint === right.fingerprint &&
    left.occurrence === right.occurrence &&
    left.runId === right.runId &&
    left.intent === right.intent &&
    left.bodyDigest === right.bodyDigest &&
    left.metadataDigest === right.metadataDigest &&
    left.body === right.body &&
    JSON.stringify([...new Set(left.labels)].sort()) ===
      JSON.stringify([...new Set(right.labels)].sort())
  )
}

function okRecords(
  records: readonly PerformanceWindowRecord[],
): readonly PerformanceWindowRecord[] {
  return [...records].sort((left, right) => left.instant - right.instant)
}

function isUnfinished(record: PerformanceWindowRecord): boolean {
  return record.state === 'claimed' || record.state === 'pending'
}

/** A live attempt belongs to the session that claimed it, not merely to a shared run id. */
function ownsSession(record: PerformanceWindowRecord, context: WindowContext): boolean {
  const expected = record.owner?.sessionId
  return expected === undefined || context.callerSessionId === expected
}

function isCursor(record: PerformanceWindowRecord): boolean {
  return (
    record.state === 'published' ||
    record.state === 'quiet' ||
    record.state === 'rejected' ||
    record.state === 'discarded'
  )
}

async function defaultConfirmed(root: string, intent: FrozenPublicationIntent): Promise<boolean> {
  const record = await readPublication(root, PERFORMANCE_JOB)
  const finding = record?.findings[intent.fingerprint]
  if (finding === undefined || typeof finding.issue !== 'number' || finding.issue <= 0) return false
  return (
    finding.lastOccurrence === intent.occurrence ||
    finding.occurrences?.includes(intent.occurrence) === true
  )
}

async function confirmedOf(
  context: WindowContext,
  intent: FrozenPublicationIntent,
): Promise<boolean> {
  return (context.confirmed ?? ((selection) => defaultConfirmed(context.checkoutPath, selection)))(
    intent,
  )
}

async function claimWindow(
  request: Extract<PerformanceWindowRequest, { action: 'claim' }>,
  context: WindowContext,
  auth: Authorization,
  records: readonly PerformanceWindowRecord[],
): Promise<WindowResult> {
  const runId = request.runId.trim()
  if (runId === '') return failure('run-id', 'Pass the claiming run id as a non-empty string')
  const ttl = request.leaseTtlMs ?? DEFAULT_WINDOW_LEASE_MS
  if (typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl <= 0) {
    return failure('lease', 'Pass a positive finite lease lifetime')
  }
  const derivation = resolveWindowInstant({
    runStart: context.runStart ?? context.now,
    recurrence: auth.recurrence,
    records,
  })
  if (derivation.status === 'ambiguous' || derivation.status === 'not-due') {
    return failure(
      `window-${derivation.status}`,
      derivation.remedy ??
        'Run performance_window action "recover" for missed periods, then retry the claim',
    )
  }
  if (derivation.status === 'replay' && derivation.record !== undefined) {
    return {
      ok: true,
      action: 'claim',
      record: derivation.record,
      records,
      replayed: true,
    }
  }
  const instant = derivation.instant
  const existing = records.find((record) => record.instant === instant)
  const nowIso = new Date(context.now).toISOString()
  if (existing !== undefined) {
    if (!isUnfinished(existing)) {
      if (existing.state === 'published' || existing.state === 'quiet') {
        return { ok: true, action: 'claim', record: existing, records, replayed: true }
      }
      return failure(
        'window-discarded',
        'The derived window is a discarded cursor mark; retry the derivation after reconciling the journal',
      )
    }
    const owner = existing.owner
    if (owner === undefined) {
      return failure(
        'window-owner',
        'The unresolved window record has no owner; inspect .dsh/backlog/performance/ before retrying',
      )
    }
    const live = (existing.leaseExpiresAt ?? 0) > context.now
    if (live) {
      if (owner.runId !== runId || !ownsSession(existing, context)) {
        return failure(
          'window-claimed',
          `The window ${performanceWindowKey(instant)} is claimed by another run/session; resume it from the owning session or wait for its lease to expire`,
        )
      }
      if (request.attempt !== undefined && request.attempt !== owner.attempt) {
        return failure(
          'attempt-mismatch',
          'Another attempt of this run owns the window; resume with the recorded attempt or reconcile the expired lease',
        )
      }
      return { ok: true, action: 'claim', record: existing, records, replayed: true }
    }
    const researchSessions = [
      ...new Set([
        ...(existing.researchSessions ?? []),
        ...(existing.owner?.sessionId === undefined ? [] : [existing.owner.sessionId]),
        ...(context.callerSessionId === undefined ? [] : [context.callerSessionId]),
      ]),
    ]
    // An expired lease is reconciled before any new attempt can own the window.
    if (existing.state === 'pending' && existing.selection !== undefined) {
      if (
        selectionBelongsToWindow(existing.selection, instant) &&
        (await confirmedOf(context, existing.selection))
      ) {
        const published: PerformanceWindowRecord = {
          ...existing,
          state: 'published',
          outcome: 'published',
          updatedAt: nowIso,
          ...(researchSessions.length === 0 ? {} : { researchSessions }),
          ...(request.report === undefined ? {} : { report: request.report }),
        }
        await writeJsonFile(performanceWindowFile(context.checkoutPath, instant), published)
        const next = okRecords(
          records.map((record) => (record.instant === instant ? published : record)),
        )
        return { ok: true, action: 'claim', record: published, records: next, replayed: true }
      }
    }
    const reconciled: PerformanceWindowRecord = {
      ...existing,
      state: existing.state as WindowState,
      owner: {
        runId,
        attempt:
          request.attempt !== undefined && request.attempt !== owner.attempt
            ? request.attempt
            : randomUUID(),
        ...(context.callerSessionId === undefined && existing.owner?.sessionId === undefined
          ? {}
          : { sessionId: context.callerSessionId ?? existing.owner?.sessionId }),
      },
      ...(researchSessions.length === 0 ? {} : { researchSessions }),
      schedule: existing.schedule ?? auth.recurrence,
      leaseExpiresAt: context.now + ttl,
      updatedAt: nowIso,
      ...(request.report === undefined ? {} : { report: request.report }),
    }
    await writeJsonFile(performanceWindowFile(context.checkoutPath, instant), reconciled)
    return {
      ok: true,
      action: 'claim',
      record: reconciled,
      records: okRecords(
        records.map((record) => (record.instant === instant ? reconciled : record)),
      ),
      replayed: false,
    }
  }
  if (derivation.status === 'resume') {
    return failure(
      'window-record',
      'The journal lost the unfinished window record; inspect .dsh/backlog/performance/ before retrying',
    )
  }
  const record: PerformanceWindowRecord = {
    instant,
    state: 'claimed',
    owner: {
      runId,
      attempt: request.attempt?.trim() || randomUUID(),
      ...(context.callerSessionId === undefined ? {} : { sessionId: context.callerSessionId }),
    },
    ...(context.callerSessionId === undefined
      ? {}
      : { researchSessions: [context.callerSessionId] }),
    schedule: auth.recurrence,
    leaseExpiresAt: context.now + ttl,
    updatedAt: nowIso,
    ...(request.report === undefined ? {} : { report: request.report }),
  }
  await writeJsonFile(performanceWindowFile(context.checkoutPath, instant), record)
  return {
    ok: true,
    action: 'claim',
    record,
    records: okRecords([...records, record]),
    replayed: false,
  }
}

async function freezeWindow(
  request: Extract<PerformanceWindowRequest, { action: 'freeze' }>,
  context: WindowContext,
  records: readonly PerformanceWindowRecord[],
): Promise<WindowResult> {
  const intent = request.intent
  if (!isValidIntent(intent)) {
    return failure(
      'intent',
      'Pass the complete frozen publication intent: canonical title, fingerprint, occurrence, run id, window bounds and label, mode, type, publication intent, body, publishable labels, and matching body/metadata digests',
    )
  }
  const labelRefusal = performanceDraftLabelsConflict(context.config, intent.labels)
  if (labelRefusal !== undefined) {
    return failure(
      'intent',
      `The frozen publication intent has unpublishable labels: ${labelRefusal}; the window stays claimed`,
    )
  }
  const markerRefusal = reservedPublisherMarkerConflict(intent.title, intent.body)
  if (markerRefusal !== undefined) {
    return failure(
      'intent',
      `The frozen publication intent is not publishable: ${markerRefusal}; the window stays claimed`,
    )
  }
  const instant = intent.window.instant
  const record = records.find((entry) => entry.instant === instant)
  if (record === undefined) {
    return failure(
      'no-window',
      'Claim the derived performance window with performance_window action "claim" before freezing a publication intent',
    )
  }
  if (
    record.state === 'published' ||
    record.state === 'quiet' ||
    record.state === 'rejected' ||
    record.state === 'discarded'
  ) {
    return failure(
      'terminal',
      `The window ${performanceWindowKey(instant)} is already ${record.state}; it cannot be frozen`,
    )
  }
  if (
    record.owner?.runId !== request.runId ||
    record.owner?.attempt !== request.attempt ||
    !ownsSession(record, context)
  ) {
    return failure(
      'owner',
      'Only the current claim holder attempt and session may freeze this window; reclaim it after the lease expires',
    )
  }
  if ((record.leaseExpiresAt ?? 0) <= context.now) {
    return failure(
      'lease-expired',
      'The window claim lease expired; claim again to reconcile the window before freezing',
    )
  }
  const nowIso = new Date(context.now).toISOString()
  if (record.state === 'pending') {
    if (record.selection !== undefined && sameIntent(record.selection, intent)) {
      return { ok: true, action: 'freeze', record, records, replayed: true }
    }
    return failure(
      'frozen-intent',
      'The window already has a different frozen publication intent; no candidate substitution is allowed for this window',
    )
  }
  if (record.state !== 'claimed') {
    return failure('state', `The window cannot be frozen from state ${record.state}`)
  }
  const frozen: PerformanceWindowRecord = {
    ...record,
    state: 'pending',
    selection: intent,
    frozenAt: nowIso,
    updatedAt: nowIso,
  }
  await writeJsonFile(performanceWindowFile(context.checkoutPath, instant), frozen)
  return {
    ok: true,
    action: 'freeze',
    record: frozen,
    records: okRecords(records.map((entry) => (entry.instant === instant ? frozen : entry))),
  }
}

async function completeWindow(
  request: Extract<PerformanceWindowRequest, { action: 'complete' }>,
  context: WindowContext,
  records: readonly PerformanceWindowRecord[],
): Promise<WindowResult> {
  if (request.outcome !== 'published' && request.outcome !== 'quiet') {
    return failure('outcome', 'Pass "published" or "quiet" as the completion outcome')
  }
  let record: PerformanceWindowRecord | undefined
  if (request.instant !== undefined) {
    record = records.find((entry) => entry.instant === request.instant)
  } else {
    const unfinished = records.filter(isUnfinished)
    if (unfinished.length > 1) {
      return failure(
        'ambiguous-window',
        'More than one unfinished window exists; pass the scheduled instant to complete the intended one',
      )
    }
    record = unfinished[0]
  }
  if (record === undefined) {
    return failure(
      'no-window',
      'There is no matching window to complete; claim the derived window first',
    )
  }
  if (
    record.owner?.runId !== request.runId ||
    record.owner?.attempt !== request.attempt ||
    !ownsSession(record, context)
  ) {
    return failure(
      'owner',
      'Only the current claim holder attempt and session may complete this window',
    )
  }
  if ((record.leaseExpiresAt ?? 0) <= context.now) {
    return failure(
      'lease-expired',
      'The window claim lease expired; claim again to reconcile the window before completing it',
    )
  }
  if (request.outcome === 'quiet') {
    if (record.state !== 'claimed' || record.selection !== undefined) {
      return failure(
        'transition',
        'quiet is only allowed as claimed -> quiet; a frozen pending window must be completed as published after publisher confirmation',
      )
    }
    const quiet: PerformanceWindowRecord = {
      ...record,
      state: 'quiet',
      outcome: 'quiet',
      updatedAt: new Date(context.now).toISOString(),
      ...(request.report === undefined ? {} : { report: request.report }),
    }
    await writeJsonFile(performanceWindowFile(context.checkoutPath, record.instant), quiet)
    return {
      ok: true,
      action: 'complete',
      record: quiet,
      records: okRecords(
        records.map((entry) => (entry.instant === record.instant ? quiet : entry)),
      ),
    }
  }
  if (record.state !== 'pending' || record.selection === undefined) {
    return failure(
      'transition',
      'complete(published) is allowed only from a pending window with a frozen publication intent',
    )
  }
  if (!selectionBelongsToWindow(record.selection, record.instant)) {
    return failure(
      'intent',
      'The frozen publication intent does not belong to this window occurrence, title, fingerprint, or format; the window stays pending',
    )
  }
  if (!(await confirmedOf(context, record.selection))) {
    return failure(
      'unconfirmed',
      'The publisher has not confirmed this frozen intent; the window stays pending and the same intent must be replayed',
    )
  }
  const published: PerformanceWindowRecord = {
    ...record,
    state: 'published',
    outcome: 'published',
    updatedAt: new Date(context.now).toISOString(),
    ...(request.report === undefined ? {} : { report: request.report }),
  }
  await writeJsonFile(performanceWindowFile(context.checkoutPath, record.instant), published)
  return {
    ok: true,
    action: 'complete',
    record: published,
    records: okRecords(
      records.map((entry) => (entry.instant === record.instant ? published : entry)),
    ),
  }
}

function onGrid(instant: number, recurrence: Recurrence): boolean {
  const offset = instant - recurrence.first
  return offset >= 0 && offset % recurrence.intervalMs === 0
}

async function recoverWindows(
  context: WindowContext,
  auth: Authorization,
  records: readonly PerformanceWindowRecord[],
): Promise<WindowResult> {
  if (records.some(isUnfinished)) {
    return failure(
      'unfinished-window',
      'Resolve the claimed or pending window before recovering missed periods; recover never touches an unfinished window',
    )
  }
  const belongsToSchedule = (record: PerformanceWindowRecord): boolean => {
    if (record.schedule !== undefined) {
      return (
        record.schedule.first === auth.recurrence.first &&
        record.schedule.intervalMs === auth.recurrence.intervalMs
      )
    }
    return onGrid(record.instant, auth.recurrence)
  }
  const unique = new Set(records.map((record) => record.instant))
  if (
    unique.size !== records.length ||
    records.some((record) => belongsToSchedule(record) && !onGrid(record.instant, auth.recurrence))
  ) {
    return failure(
      'ambiguous-journal',
      'The performance window journal is inconsistent with its daily UTC recurrence; inspect .dsh/backlog/performance/ before recovering',
    )
  }
  const step = auth.recurrence.intervalMs
  const recoveryStart = context.runStart ?? context.now
  const days = Math.floor((recoveryStart - auth.recurrence.first) / step)
  if (days < 0) {
    return failure(
      'window-not-due',
      'Check the performance job recurrence rule: no recurrence has started at or before this run',
    )
  }
  const latest = auth.recurrence.first + days * step
  if (records.some((record) => record.instant > latest)) {
    return failure(
      'ambiguous-journal',
      'The journal records a window after the latest recurrence; inspect .dsh/backlog/performance/ before recovering',
    )
  }
  const active = records.filter((record) => isCursor(record) && belongsToSchedule(record))
  const legacy = records.filter((record) => isCursor(record) && !belongsToSchedule(record))
  const last = active.at(-1)
  if (last === undefined && legacy.length === 0) {
    return { ok: true, action: 'recover', records, discarded: [] }
  }
  if (last !== undefined && last.instant >= latest) {
    return { ok: true, action: 'recover', records, discarded: [] }
  }
  const missed: number[] = []
  const legacyLatest = legacy.reduce(
    (value, record) => Math.max(value, record.instant),
    Number.NEGATIVE_INFINITY,
  )
  const legacyStart =
    legacyLatest === Number.NEGATIVE_INFINITY || legacyLatest < auth.recurrence.first
      ? auth.recurrence.first
      : auth.recurrence.first +
        (Math.floor((legacyLatest - auth.recurrence.first) / step) + 1) * step
  const activeStart = last === undefined ? legacyStart : last.instant + step
  const start = Math.max(activeStart, legacyStart)
  for (let instant = start; instant < latest; instant += step) {
    if (records.some((record) => record.instant === instant)) {
      return failure(
        'ambiguous-journal',
        'The journal has a record at a missed recurrence instant; inspect .dsh/backlog/performance/ before recovering',
      )
    }
    missed.push(instant)
  }
  const nowIso = new Date(context.now).toISOString()
  const added: PerformanceWindowRecord[] = missed.map((instant) => ({
    instant,
    state: 'discarded',
    schedule: auth.recurrence,
    updatedAt: nowIso,
  }))
  // All discard marks are replaced in one atomic file write, so a failed write
  // never leaves a partially advanced recurrence cursor for readers.
  const discardMarks = [...records.filter((record) => record.state === 'discarded'), ...added].sort(
    (left, right) => left.instant - right.instant,
  )
  await writeJsonFile(performanceDiscardFile(context.checkoutPath), {
    version: 1,
    records: discardMarks,
  })
  return {
    ok: true,
    action: 'recover',
    records: okRecords([...records, ...added]),
    discarded: missed,
  }
}

/** Execute one `performance_window` action against the private window journal. */
export async function executePerformanceWindow(
  request: PerformanceWindowRequest,
  context: WindowContext,
): Promise<WindowResult> {
  const auth = authorize(context)
  if ('ok' in auth) return auth
  if (!isRecord(request) || typeof request.action !== 'string') {
    return failure(
      'arguments',
      `Pass one of the performance_window actions: claim, freeze, complete, recover, read`,
    )
  }
  try {
    if (request.action === 'read') {
      return {
        ok: true,
        action: 'read',
        records: await readPerformanceWindowRecords(context.checkoutPath),
      }
    }
    return await withStateLock(lockFile(context.checkoutPath), async () => {
      const records = await readPerformanceWindowRecords(context.checkoutPath)
      switch (request.action) {
        case 'claim':
          return claimWindow(request, context, auth, records)
        case 'freeze':
          return freezeWindow(request, context, records)
        case 'complete':
          return completeWindow(request, context, records)
        case 'recover':
          return recoverWindows(context, auth, records)
        default:
          return failure(
            'action',
            `Unknown performance_window action; use one of: claim, freeze, complete, recover, read`,
          )
      }
    })
  } catch {
    return failure(
      'journal',
      'The performance window journal could not be read or written; inspect .dsh/backlog/performance/ in the automation checkout and retry',
    )
  }
}

/**
 * Terminally close a frozen pending window after an irreversible draft refusal
 * before any external write. The selection and rejection reason stay private.
 */
export async function recordPerformanceRejection(input: {
  readonly checkoutPath: string
  readonly occurrence?: string
  readonly runId?: string
  readonly reason: string
}): Promise<WindowResult> {
  try {
    return await withStateLock(lockFile(input.checkoutPath), async () => {
      const records = await readPerformanceWindowRecords(input.checkoutPath)
      const occurrence = input.occurrence?.trim()
      const logicalRunId = input.runId?.trim()
      if (occurrence === undefined && logicalRunId === undefined) {
        return failure(
          'no-window',
          'A terminal rejection must identify the frozen occurrence or logical run identity',
        )
      }
      // A unique frozen occurrence is authoritative; a session-id fallback can
      // never veto it when the caller did not pass the logical run id.
      const candidates = records.filter(
        (record) =>
          record.state === 'pending' &&
          record.selection !== undefined &&
          (occurrence !== undefined
            ? record.selection.occurrence === occurrence
            : logicalRunId !== undefined &&
              (record.selection.runId === logicalRunId || record.owner?.runId === logicalRunId)),
      )
      const record = candidates.length === 1 ? candidates[0] : undefined
      if (record === undefined) {
        return failure(
          'no-window',
          'There is no single matching pending performance window to reject',
        )
      }
      const rejected: PerformanceWindowRecord = {
        ...record,
        state: 'rejected',
        outcome: 'rejected',
        rejection: input.reason.slice(0, 300),
        updatedAt: new Date().toISOString(),
      }
      await writeJsonFile(performanceWindowFile(input.checkoutPath, record.instant), rejected)
      return {
        ok: true,
        action: 'complete',
        record: rejected,
        records: okRecords(
          records.map((entry) => (entry.instant === record.instant ? rejected : entry)),
        ),
      }
    })
  } catch {
    return failure(
      'journal',
      'The performance window rejection could not be recorded; inspect .dsh/backlog/performance/ in the automation checkout and retry',
    )
  }
}

/** The Host seams the registered `performance_window` tool is wired to. */
export interface PerformanceWindowSeams {
  readonly resolveRoot: (exec: ToolRunContext) => string
  readonly readConfig: (root: string) => BacklogConfig
  readonly mainRoot: (exec: ToolRunContext) => string | undefined
  readonly callerPrompt: (exec: ToolRunContext) => string | undefined
  readonly now: () => number
  /** Session start time for window derivation; defaults to now(). */
  readonly runStart?: (exec: ToolRunContext) => number
  readonly callerSessionId?: (exec: ToolRunContext) => string | undefined
  readonly confirmed?: (intent: FrozenPublicationIntent) => Promise<boolean>
}

const INTENT_KEYS = [
  'window',
  'mode',
  'type',
  'candidateId',
  'title',
  'fingerprint',
  'occurrence',
  'runId',
  'intent',
  'bodyDigest',
  'metadataDigest',
  'body',
  'labels',
] as const

function intentFromArgs(value: unknown): FrozenPublicationIntent | undefined {
  if (!isRecord(value)) return undefined
  for (const key of INTENT_KEYS) {
    if (!(key in value)) return undefined
  }
  return value as unknown as FrozenPublicationIntent
}

function requestFromArgs(args: unknown): PerformanceWindowRequest | undefined {
  if (!isRecord(args)) return undefined
  const action = args.action
  if (action === 'claim') {
    if (typeof args.runId !== 'string') return undefined
    return {
      action,
      runId: args.runId,
      ...(typeof args.attempt === 'string' ? { attempt: args.attempt } : {}),
      ...(typeof args.leaseTtlMs === 'number' ? { leaseTtlMs: args.leaseTtlMs } : {}),
      ...(typeof args.report === 'string' ? { report: args.report } : {}),
    }
  }
  if (action === 'freeze') {
    if (typeof args.runId !== 'string' || typeof args.attempt !== 'string') return undefined
    const intent = intentFromArgs(args.intent)
    if (intent === undefined) return undefined
    return { action, runId: args.runId, attempt: args.attempt, intent }
  }
  if (action === 'complete') {
    if (
      typeof args.runId !== 'string' ||
      typeof args.attempt !== 'string' ||
      (args.outcome !== 'published' && args.outcome !== 'quiet')
    ) {
      return undefined
    }
    return {
      action,
      runId: args.runId,
      attempt: args.attempt,
      outcome: args.outcome,
      ...(typeof args.instant === 'number' ? { instant: args.instant } : {}),
      ...(typeof args.report === 'string' ? { report: args.report } : {}),
    }
  }
  if (action === 'recover' || action === 'read') return { action }
  return undefined
}

const JSON_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args: unknown, value: unknown) => [
    { type: 'text' as const, text: JSON.stringify(value, null, 2) },
  ],
} satisfies ToolDefinition['output']

const INTENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    window: {
      type: 'object',
      additionalProperties: false,
      properties: {
        instant: { type: 'number' },
        from: { type: 'number' },
        to: { type: 'number' },
        label: { type: 'string', enum: [...WINDOW_LABELS] },
      },
      required: ['instant', 'from', 'to', 'label'],
    },
    mode: { type: 'string', enum: ['confirmed', 'estimated', 'insufficient'] },
    type: { type: 'string', enum: ['optimization', 'measurement-gap'] },
    candidateId: { type: 'string' },
    title: { type: 'string' },
    fingerprint: { type: 'string' },
    occurrence: { type: 'string' },
    runId: { type: 'string' },
    intent: { type: 'string', enum: ['create', 'comment', 'reopen'] },
    bodyDigest: { type: 'string' },
    metadataDigest: { type: 'string' },
    body: { type: 'string' },
    labels: { type: 'array', items: { type: 'string' } },
  },
  required: [...INTENT_KEYS],
} as const

/**
 * The `performance_window` Host tool: durable window ownership, atomic frozen
 * publication intent, owner-only completion, missed-period recovery, and a
 * read-only journal read. Registration starts nothing.
 */
export function buildPerformanceWindowTool(seams: PerformanceWindowSeams): ToolDefinition {
  return {
    name: 'performance_window',
    description:
      'Manage the private performance observation window before and after publication. Actions: claim the derived scheduled window, freeze the complete publication intent atomically (idempotent for the same digest, refuses a different one), complete as quiet from claimed or published from a confirmed pending window, recover missed recurrence periods as discarded cursor marks, or read the journal without writing. Only the scheduled performance job may call it.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['claim', 'freeze', 'complete', 'recover', 'read'],
          description: 'Window action to perform.',
        },
        runId: { type: 'string', description: 'Logical run identity of the caller.' },
        attempt: { type: 'string', description: 'Owner attempt returned by claim.' },
        leaseTtlMs: { type: 'number', description: 'Optional positive claim lease lifetime.' },
        report: { type: 'string', description: 'Private report reference.' },
        instant: {
          type: 'number',
          description:
            'Optional scheduled UTC instant for complete when more than one window is unfinished.',
        },
        outcome: {
          type: 'string',
          enum: ['published', 'quiet'],
          description: 'Completion outcome: quiet from claimed, published from confirmed pending.',
        },
        intent: INTENT_SCHEMA,
      },
      required: ['action'],
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      const request = requestFromArgs(args)
      if (request === undefined) {
        return failure(
          'arguments',
          'Pass a valid performance_window action with its required fields: claim(runId), freeze(runId, attempt, intent), complete(runId, attempt, outcome), recover, or read',
        )
      }
      try {
        const callerRoot = seams.resolveRoot(exec)
        const config = seams.readConfig(callerRoot)
        const boundRoot = seams.mainRoot(exec)
        if (boundRoot === undefined) {
          return failure(
            'unbound-project',
            'Run `backlog_admin` action "bootstrap" so the performance job has its bound main project',
          )
        }
        const context: WindowContext = {
          checkoutPath: callerRoot,
          config,
          callerPrompt: seams.callerPrompt(exec) ?? '',
          boundRoot,
          now: seams.now(),
          ...(seams.runStart === undefined ? {} : { runStart: seams.runStart(exec) }),
          ...(seams.callerSessionId === undefined
            ? {}
            : { callerSessionId: seams.callerSessionId(exec) }),
          ...(seams.confirmed === undefined ? {} : { confirmed: seams.confirmed }),
        }
        return await executePerformanceWindow(request, context)
      } catch {
        return failure(
          'host-input',
          'The performance window inputs could not be read; restore the Host configuration and retry',
        )
      }
    },
  }
}
