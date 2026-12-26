import { createHash, randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { BacklogConfig } from './config.js'
import {
  derivePublicationWindow,
  isTerminalPublicationState,
  type PublicationRecurrence,
  publicationRecurrenceOf,
  publicationWindowBounds,
  publicationWindowKey,
} from './publication-window.js'
import { fingerprintOf, publishableLabelConflict } from './publisher.js'
import { backlogTaskMarker, registryIdOf } from './schedule.js'
import { readPublication, stateDirectory, withStateLock, writeJsonFile } from './state.js'
import {
  TOKENOMICS_JOB,
  TOKENOMICS_LABEL,
  TOKENOMICS_WINDOW_LABELS,
  type TokenomicsFollowUpRecord,
  type TokenomicsFrozenIntent,
  type TokenomicsWindowLabel,
  type TokenomicsWindowRecord,
  type TokenomicsWindowResult,
  type WindowOutcome,
} from './tokenomics-contract.js'

/** Default lease covering the 30-minute bounded investigation. */
export const DEFAULT_TOKENOMICS_WINDOW_LEASE_MS = 45 * 60_000

export function tokenomicsWindowDirectory(root: string): string {
  return join(stateDirectory(root), TOKENOMICS_JOB)
}

export function tokenomicsWindowKey(instant: number): string {
  return publicationWindowKey(instant)
}

export function tokenomicsWindowFile(root: string, instant: number): string {
  return join(tokenomicsWindowDirectory(root), `${publicationWindowKey(instant)}.json`)
}

function failure(reason: string, remedy: string): TokenomicsWindowResult {
  return { ok: false, reason, remedy }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFollowUpRecord(value: unknown): value is TokenomicsFollowUpRecord {
  if (!isRecord(value)) return false
  if (value.candidateId !== undefined && typeof value.candidateId !== 'string') return false
  if (
    value.type !== undefined &&
    value.type !== 'optimization' &&
    value.type !== 'measurement-gap'
  ) {
    return false
  }
  if (typeof value.component !== 'string' || value.component.trim() === '') return false
  if (typeof value.mechanism !== 'string' || value.mechanism.trim() === '') return false
  if (
    value.issue !== undefined &&
    (typeof value.issue !== 'number' || !Number.isSafeInteger(value.issue) || value.issue <= 0)
  ) {
    return false
  }
  if (!isRecord(value.followUp)) return false
  const followUp = value.followUp
  if (
    typeof followUp.status !== 'string' ||
    !['improved', 'missed-target', 'regressed', 'pending'].includes(followUp.status)
  ) {
    return false
  }
  if (typeof followUp.reason !== 'string' || followUp.reason.trim() === '') return false
  if (typeof followUp.stopRecurrence !== 'boolean') return false
  if (followUp.autoClose !== false || followUp.ownerApproval !== false) return false
  for (const key of ['remainingLoss', 'improvement'] as const) {
    const field = followUp[key]
    if (field !== undefined && (typeof field !== 'number' || !Number.isFinite(field))) return false
  }
  return true
}

const STATES: ReadonlySet<string> = new Set([
  'claimed',
  'pending',
  'published',
  'quiet',
  'withheld',
])
const OUTCOMES: ReadonlySet<string> = new Set(['pending', 'published', 'quiet', 'withheld'])

function parseRecord(value: unknown, file: string): TokenomicsWindowRecord {
  if (!isRecord(value)) throw new Error(`tokenomics window record "${file}" is not an object`)
  if (typeof value.instant !== 'number' || !Number.isFinite(value.instant)) {
    throw new Error(`tokenomics window record "${file}" has no finite instant`)
  }
  if (typeof value.state !== 'string' || !STATES.has(value.state)) {
    throw new Error(`tokenomics window record "${file}" has an unknown state`)
  }
  if (
    value.outcome !== undefined &&
    (typeof value.outcome !== 'string' || !OUTCOMES.has(value.outcome))
  ) {
    throw new Error(`tokenomics window record "${file}" has an unknown outcome`)
  }
  return value as unknown as TokenomicsWindowRecord
}

/** Read all tokenomics window records sorted by occurrence; corrupt records fail closed. */
export async function readTokenomicsWindowRecords(
  root: string,
): Promise<readonly TokenomicsWindowRecord[]> {
  let names: string[]
  try {
    names = await readdir(tokenomicsWindowDirectory(root))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const records: TokenomicsWindowRecord[] = []
  for (const name of names.sort()) {
    if (!name.endsWith('.json')) continue
    const file = join(tokenomicsWindowDirectory(root), name)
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
      throw new Error(`tokenomics window record "${basename(file)}" is not valid JSON`)
    }
    records.push(parseRecord(parsed, basename(file)))
  }
  return records.sort((left, right) => left.instant - right.instant)
}

export interface TokenomicsWindowContext {
  readonly checkoutPath: string
  readonly config: BacklogConfig
  readonly callerPrompt: string
  readonly boundRoot: string
  readonly now: number
  readonly runStart?: number
  readonly callerSessionId?: string
  readonly confirmed?: (intent: TokenomicsFrozenIntent) => Promise<boolean>
}

function authorize(
  context: TokenomicsWindowContext,
): { recurrence: PublicationRecurrence } | TokenomicsWindowResult {
  const job = context.config.jobs.find((entry) => entry.id === TOKENOMICS_JOB)
  if (job === undefined || !job.enabled) {
    return failure(
      'disabled',
      `Enable the "${TOKENOMICS_JOB}" job in .dsh/backlog.json and run backlog_admin action "bootstrap"`,
    )
  }
  const expected = backlogTaskMarker(
    TOKENOMICS_JOB,
    context.checkoutPath,
    registryIdOf(context.boundRoot),
  )
  if (!context.callerPrompt.includes(expected)) {
    return failure(
      'caller',
      'Run this tool from the scheduled tokenomics session in its automation checkout; an unbound session reads or writes no tokenomics state',
    )
  }
  if (!Number.isFinite(context.now)) return failure('clock', 'Retry with a valid Host clock')
  const recurrence = publicationRecurrenceOf(job.rrule)
  if (recurrence === undefined) {
    return failure('recurrence', 'Use a daily UTC recurrence rule for the tokenomics job')
  }
  return { recurrence }
}

function labelConflict(config: BacklogConfig): string | undefined {
  const job = config.jobs.find((entry) => entry.id === TOKENOMICS_JOB)
  if (job?.enabled !== true) return undefined
  for (const key of ['approval', 'explore', 'propose', 'apply'] as const) {
    if (config.labels[key].trim().toLowerCase() === TOKENOMICS_LABEL) {
      return `Set labels.${key} in .dsh/backlog.json to a label other than "${TOKENOMICS_LABEL}"; the enabled tokenomics job requires "${TOKENOMICS_LABEL}" as its draft label`
    }
  }
  return undefined
}

export function tokenomicsLabelConflict(config: BacklogConfig): string | undefined {
  return labelConflict(config)
}

export function tokenomicsDraftLabelsConflict(
  config: BacklogConfig,
  rawLabels: readonly string[],
): string | undefined {
  const conflict = labelConflict(config)
  if (conflict !== undefined) return conflict
  if (rawLabels.some((label) => label.trim() === '' || label !== label.trim())) {
    return 'draft labels must be non-empty trimmed strings'
  }
  for (const label of rawLabels) {
    const conflict = publishableLabelConflict(label, config.labels.approval)
    if (conflict !== undefined) return conflict
  }
  if (!rawLabels.includes(TOKENOMICS_LABEL)) {
    const variant = rawLabels.some((label) => label.trim().toLowerCase() === TOKENOMICS_LABEL)
    return variant
      ? `rename the draft label "${TOKENOMICS_LABEL}" to the exact lower-case "${TOKENOMICS_LABEL}" required by the publisher`
      : `a tokenomics publication requires the "${TOKENOMICS_LABEL}" draft label`
  }
  if (
    rawLabels.filter((label) => label.toLowerCase() === TOKENOMICS_LABEL).length !== 1 ||
    rawLabels.filter((label) => label === TOKENOMICS_LABEL).length !== 1
  ) {
    return `the "${TOKENOMICS_LABEL}" draft label must appear once in its exact lower-case form`
  }
  for (const key of ['approval', 'explore', 'propose', 'apply'] as const) {
    const ownerLabel = config.labels[key].trim().toLowerCase()
    const offending = rawLabels.find((label) => label.trim().toLowerCase() === ownerLabel)
    if (offending !== undefined) {
      return `draft labels must not include the owner label "${offending}" from labels.${key}`
    }
  }
  return undefined
}

export function publicationBodyDigest(body: string): string {
  return createHash('sha256').update(body).digest('hex')
}

export function publicationMetadataDigest(input: {
  readonly jobId?: string
  readonly title: string
  readonly labels?: readonly string[]
  readonly occurrence: string
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        job: input.jobId ?? TOKENOMICS_JOB,
        title: input.title.trim(),
        labels: [...new Set(input.labels ?? [])].sort(),
        occurrence: input.occurrence,
      }),
    )
    .digest('hex')
}

export function publicationDigests(input: {
  readonly title: string
  readonly body: string
  readonly labels?: readonly string[]
  readonly occurrence: string
  readonly jobId?: string
}): { readonly bodyDigest: string; readonly metadataDigest: string } {
  return {
    bodyDigest: publicationBodyDigest(input.body),
    metadataDigest: publicationMetadataDigest(input),
  }
}

function isValidIntent(value: unknown): value is TokenomicsFrozenIntent {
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
    !(TOKENOMICS_WINDOW_LABELS as readonly string[]).includes(window.label)
  ) {
    return false
  }
  const bounds = publicationWindowBounds(window.instant, window.label as TokenomicsWindowLabel)
  if (window.from !== bounds.from || window.to !== bounds.to) return false
  if (typeof value.mode !== 'string' || !['billed', 'estimated', 'resource'].includes(value.mode)) {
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
  const title = value.title as string
  const occurrence = value.occurrence as string
  const fingerprint = value.fingerprint as string
  const expectedPrefix =
    value.type === 'optimization' ? '[Tokenomics][Optimize] ' : '[Tokenomics][Measure] '
  if (!title.startsWith(expectedPrefix) || title !== title.trim()) return false
  if (occurrence !== publicationWindowKey(window.instant)) return false
  if (
    !/^[0-9a-f]{16}$/u.test(fingerprint) ||
    fingerprint !== fingerprintOf(TOKENOMICS_JOB, title)
  ) {
    return false
  }
  if (typeof value.bodyDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(value.bodyDigest))
    return false
  if (typeof value.metadataDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(value.metadataDigest)) {
    return false
  }
  if (typeof value.body !== 'string' || value.body.trim() === '') return false
  if (publicationBodyDigest(value.body) !== value.bodyDigest) return false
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
  if (!labels.includes(TOKENOMICS_LABEL)) return false
  if (
    labels.filter((label) => label.toLowerCase() === TOKENOMICS_LABEL).length !== 1 ||
    labels.filter((label) => label === TOKENOMICS_LABEL).length !== 1
  ) {
    return false
  }
  const expectedMetadata = publicationMetadataDigest({
    jobId: TOKENOMICS_JOB,
    title,
    labels,
    occurrence,
  })
  return expectedMetadata === value.metadataDigest
}

function sameIntent(left: TokenomicsFrozenIntent, right: TokenomicsFrozenIntent): boolean {
  const sameLabels = (a: readonly string[], b: readonly string[]): boolean => {
    const leftLabels = [...new Set(a)].sort()
    const rightLabels = [...new Set(b)].sort()
    return (
      leftLabels.length === rightLabels.length &&
      leftLabels.every((label, index) => label === rightLabels[index])
    )
  }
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
    sameLabels(left.labels, right.labels)
  )
}

function okRecords(records: readonly TokenomicsWindowRecord[]): readonly TokenomicsWindowRecord[] {
  return [...records].sort((left, right) => left.instant - right.instant)
}

function isUnfinished(record: TokenomicsWindowRecord): boolean {
  return record.state === 'claimed' || record.state === 'pending'
}

async function defaultConfirmed(root: string, intent: TokenomicsFrozenIntent): Promise<boolean> {
  const record = await readPublication(root, TOKENOMICS_JOB)
  const finding = record?.findings[intent.fingerprint]
  if (finding === undefined || typeof finding.issue !== 'number' || finding.issue <= 0) return false
  return (
    finding.lastOccurrence === intent.occurrence ||
    finding.occurrences?.includes(intent.occurrence) === true
  )
}

async function confirmedOf(
  context: TokenomicsWindowContext,
  intent: TokenomicsFrozenIntent,
): Promise<boolean> {
  return (context.confirmed ?? ((selection) => defaultConfirmed(context.checkoutPath, selection)))(
    intent,
  )
}

type Request =
  | {
      readonly action: 'claim'
      readonly runId: string
      readonly attempt?: string
      readonly leaseTtlMs?: number
      readonly report?: string
    }
  | {
      readonly action: 'freeze'
      readonly runId: string
      readonly attempt: string
      readonly intent: TokenomicsFrozenIntent
    }
  | {
      readonly action: 'complete'
      readonly runId: string
      readonly attempt: string
      readonly instant?: number
      readonly outcome: WindowOutcome
      readonly report?: string
      readonly reason?: string
      readonly followUps?: readonly TokenomicsFollowUpRecord[]
    }
  | { readonly action: 'recover' }
  | { readonly action: 'read' }

async function claimWindow(
  request: Extract<Request, { action: 'claim' }>,
  context: TokenomicsWindowContext,
  recurrence: PublicationRecurrence,
  records: readonly TokenomicsWindowRecord[],
): Promise<TokenomicsWindowResult> {
  const sessionId = context.callerSessionId?.trim()
  if (sessionId === undefined || sessionId === '') {
    return failure(
      'caller-session',
      'Run this action from a Host session with a trusted caller session identity',
    )
  }
  const runId = request.runId.trim()
  if (runId === '') return failure('run-id', 'Pass the claiming run id as a non-empty string')
  const ttl = request.leaseTtlMs ?? DEFAULT_TOKENOMICS_WINDOW_LEASE_MS
  if (typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl <= 0) {
    return failure('lease', 'Pass a positive finite lease lifetime')
  }
  const derivation = derivePublicationWindow({
    runStart: context.runStart ?? context.now,
    recurrence,
    records,
    jobName: TOKENOMICS_JOB,
  })
  if (derivation.status === 'ambiguous' || derivation.status === 'not-due') {
    return failure(
      `window-${derivation.status}`,
      derivation.remedy ?? 'Reconcile the missed tokenomics recurrence periods and retry',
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
      return { ok: true, action: 'claim', record: existing, records, replayed: true }
    }
    const owner = existing.owner
    if (owner === undefined) {
      return failure(
        'window-owner',
        'The unresolved tokenomics window has no owner; inspect .dsh/backlog/tokenomics/ and retry',
      )
    }
    const live = (existing.leaseExpiresAt ?? 0) > context.now
    if (live) {
      if (owner.runId !== runId || owner.sessionId !== sessionId) {
        return failure(
          'window-claimed',
          `The window ${publicationWindowKey(instant)} is claimed by another run; wait for its lease to expire`,
        )
      }
      if (request.attempt !== undefined && request.attempt !== owner.attempt) {
        return failure(
          'attempt-mismatch',
          'Another attempt of this run owns the window; resume with the recorded attempt',
        )
      }
      return { ok: true, action: 'claim', record: existing, records, replayed: true }
    }
    if (existing.state === 'pending' && existing.selection !== undefined) {
      if ((await confirmedOf(context, existing.selection)) === true) {
        const published: TokenomicsWindowRecord = {
          ...existing,
          state: 'published',
          outcome: 'published',
          updatedAt: nowIso,
        }
        await writeJsonFile(tokenomicsWindowFile(context.checkoutPath, instant), published)
        return {
          ok: true,
          action: 'claim',
          record: published,
          records: okRecords(
            records.map((entry) => (entry.instant === instant ? published : entry)),
          ),
          replayed: true,
        }
      }
    }
    const researchSessions = [
      ...new Set([
        ...(existing.researchSessions ?? []),
        ...(existing.owner?.sessionId === undefined ? [] : [existing.owner.sessionId]),
        ...(context.callerSessionId === undefined ? [] : [context.callerSessionId]),
      ]),
    ]
    const reconciled: TokenomicsWindowRecord = {
      ...existing,
      // A pending frozen selection stays pending; only the claim owner changes.
      state: existing.state,
      owner: {
        runId,
        attempt:
          request.attempt !== undefined && request.attempt !== owner.attempt
            ? request.attempt
            : randomUUID(),
        sessionId,
      },
      ...(researchSessions.length === 0 ? {} : { researchSessions }),
      schedule: existing.schedule ?? recurrence,
      leaseExpiresAt: context.now + ttl,
      updatedAt: nowIso,
      ...(request.report === undefined ? {} : { report: request.report }),
    }
    await writeJsonFile(tokenomicsWindowFile(context.checkoutPath, instant), reconciled)
    return {
      ok: true,
      action: 'claim',
      record: reconciled,
      records: okRecords(records.map((entry) => (entry.instant === instant ? reconciled : entry))),
      replayed: false,
    }
  }
  if (derivation.status === 'resume') {
    return failure(
      'window-record',
      'The tokenomics window journal lost the unfinished record; inspect .dsh/backlog/tokenomics/ and retry',
    )
  }
  const record: TokenomicsWindowRecord = {
    instant,
    state: 'claimed',
    owner: {
      runId,
      attempt: request.attempt?.trim() || randomUUID(),
      sessionId,
    },
    researchSessions: [sessionId],
    schedule: recurrence,
    leaseExpiresAt: context.now + ttl,
    updatedAt: nowIso,
    ...(request.report === undefined ? {} : { report: request.report }),
  }
  await writeJsonFile(tokenomicsWindowFile(context.checkoutPath, instant), record)
  return {
    ok: true,
    action: 'claim',
    record,
    records: okRecords([...records, record]),
    replayed: false,
  }
}

async function freezeWindow(
  request: Extract<Request, { action: 'freeze' }>,
  context: TokenomicsWindowContext,
  records: readonly TokenomicsWindowRecord[],
): Promise<TokenomicsWindowResult> {
  const sessionId = context.callerSessionId?.trim()
  if (sessionId === undefined || sessionId === '') {
    return failure(
      'caller-session',
      'Run this action from a Host session with a trusted caller session identity',
    )
  }
  const intent = request.intent
  if (!isValidIntent(intent)) {
    return failure(
      'intent',
      'Pass the complete frozen publication intent: canonical title, fingerprint, occurrence, run id, window bounds and label, mode, type, publication intent, body, publishable labels, and matching body/metadata digests',
    )
  }
  const labelRefusal = tokenomicsDraftLabelsConflict(context.config, intent.labels)
  if (labelRefusal !== undefined) {
    return failure(
      'intent',
      `The frozen publication intent has unpublishable labels: ${labelRefusal}; the window stays claimed`,
    )
  }
  const instant = intent.window.instant
  const record = records.find((entry) => entry.instant === instant)
  if (record === undefined) {
    return failure(
      'no-window',
      'Claim the derived tokenomics window with tokenomics_window action "claim" before freezing',
    )
  }
  if (isTerminalPublicationState(record.state)) {
    return failure(
      'terminal',
      `The window ${publicationWindowKey(instant)} is already ${record.state}; it cannot be frozen`,
    )
  }
  if (
    record.owner?.runId !== request.runId ||
    record.owner?.attempt !== request.attempt ||
    record.owner?.sessionId !== sessionId
  ) {
    return failure(
      'owner',
      'Only the current claim holder attempt may freeze this window; reclaim it after the lease expires',
    )
  }
  if ((record.leaseExpiresAt ?? 0) <= context.now) {
    return failure('lease-expired', 'The window claim lease expired; claim again before freezing')
  }
  const nowIso = new Date(context.now).toISOString()
  if (record.state === 'pending') {
    if (record.selection !== undefined && sameIntent(record.selection, intent)) {
      return { ok: true, action: 'freeze', record, records, replayed: true }
    }
    return failure(
      'frozen-intent',
      'The window already has a different frozen intent; no candidate substitution is allowed',
    )
  }
  if (record.state !== 'claimed')
    return failure('state', `The window cannot be frozen from state ${record.state}`)
  const frozen: TokenomicsWindowRecord = {
    ...record,
    state: 'pending',
    outcome: 'pending',
    selection: intent,
    frozenAt: nowIso,
    updatedAt: nowIso,
  }
  await writeJsonFile(tokenomicsWindowFile(context.checkoutPath, instant), frozen)
  return {
    ok: true,
    action: 'freeze',
    record: frozen,
    records: okRecords(records.map((entry) => (entry.instant === instant ? frozen : entry))),
  }
}

async function completeWindow(
  request: Extract<Request, { action: 'complete' }>,
  context: TokenomicsWindowContext,
  records: readonly TokenomicsWindowRecord[],
): Promise<TokenomicsWindowResult> {
  const sessionId = context.callerSessionId?.trim()
  if (sessionId === undefined || sessionId === '') {
    return failure(
      'caller-session',
      'Run this action from a Host session with a trusted caller session identity',
    )
  }
  if (!['published', 'quiet', 'withheld'].includes(request.outcome)) {
    return failure('outcome', 'Pass "published", "quiet", or "withheld" as the completion outcome')
  }
  if (request.outcome === 'withheld') {
    return failure(
      'transition',
      'withheld is recorded only by the trusted pre-send refusal path; complete accepts "published" or "quiet"',
    )
  }
  if (request.followUps !== undefined && !request.followUps.every(isFollowUpRecord)) {
    return failure(
      'follow-up',
      'Pass private follow-up verdicts with component, mechanism, status, reason, and stopRecurrence',
    )
  }
  let record: TokenomicsWindowRecord | undefined
  if (request.instant !== undefined) {
    record = records.find((entry) => entry.instant === request.instant)
  } else {
    const unfinished = records.filter(isUnfinished)
    if (unfinished.length > 1) {
      return failure(
        'ambiguous-window',
        'More than one unfinished window exists; pass the scheduled instant',
      )
    }
    record = unfinished[0]
  }
  if (record === undefined)
    return failure(
      'no-window',
      'There is no matching tokenomics window to complete; claim it first',
    )
  if (
    record.owner?.runId !== request.runId ||
    record.owner?.attempt !== request.attempt ||
    record.owner?.sessionId !== sessionId
  ) {
    return failure('owner', 'Only the current claim holder attempt may complete this window')
  }
  if ((record.leaseExpiresAt ?? 0) <= context.now) {
    return failure(
      'lease-expired',
      'The window claim lease expired; claim again before completing it',
    )
  }
  const nowIso = new Date(context.now).toISOString()
  if (request.outcome === 'quiet') {
    if (record.state !== 'claimed' || record.selection !== undefined) {
      return failure(
        'transition',
        'quiet is only allowed as claimed -> quiet; a frozen pending window must complete through publication or withholding',
      )
    }
    const quiet: TokenomicsWindowRecord = {
      ...record,
      state: 'quiet',
      outcome: 'quiet',
      updatedAt: nowIso,
      ...(request.report === undefined ? {} : { report: request.report }),
      ...(request.followUps === undefined ? {} : { followUps: request.followUps }),
    }
    await writeJsonFile(tokenomicsWindowFile(context.checkoutPath, record.instant), quiet)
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
      `${request.outcome} is allowed only from a pending window with a frozen publication intent`,
    )
  }
  if (!isValidIntent(record.selection) || record.selection.window.instant !== record.instant) {
    return failure(
      'intent',
      'The frozen publication intent does not belong to this window occurrence; the window stays pending',
    )
  }
  if (request.outcome === 'published') {
    if (!(await confirmedOf(context, record.selection))) {
      return failure(
        'unconfirmed',
        'The publisher has not confirmed this frozen intent; the window stays pending and the same intent must be replayed',
      )
    }
  }
  const terminal: TokenomicsWindowRecord = {
    ...record,
    state: request.outcome,
    outcome: request.outcome,
    updatedAt: nowIso,
    ...(request.report === undefined ? {} : { report: request.report }),
    ...(request.followUps === undefined ? {} : { followUps: request.followUps }),
  }
  await writeJsonFile(tokenomicsWindowFile(context.checkoutPath, record.instant), terminal)
  return {
    ok: true,
    action: 'complete',
    record: terminal,
    records: okRecords(
      records.map((entry) => (entry.instant === record.instant ? terminal : entry)),
    ),
  }
}

async function recoverWindows(
  context: TokenomicsWindowContext,
  recurrence: PublicationRecurrence,
  records: readonly TokenomicsWindowRecord[],
): Promise<TokenomicsWindowResult> {
  if (records.some(isUnfinished)) {
    return failure(
      'unfinished-window',
      'Resolve the claimed or pending window before recovering missed periods; recover never touches an unfinished window',
    )
  }
  const latestDerivation = derivePublicationWindow({
    runStart: context.now,
    recurrence,
    records,
    jobName: TOKENOMICS_JOB,
  })
  if (latestDerivation.status !== 'ambiguous') {
    return { ok: true, action: 'recover', records, discarded: [] }
  }
  const nowIso = new Date(context.now).toISOString()
  const active = records.filter(
    (record) =>
      isTerminalPublicationState(record.state) &&
      record.schedule !== undefined &&
      record.schedule.first === recurrence.first &&
      record.schedule.intervalMs === recurrence.intervalMs,
  )
  const last = active.at(-1)
  const step = recurrence.intervalMs
  const days = Math.floor((context.now - recurrence.first) / step)
  const latest = recurrence.first + days * step
  const start = last === undefined ? recurrence.first : last.instant + step
  const added: TokenomicsWindowRecord[] = []
  for (let instant = start; instant < latest; instant += step) {
    if (records.some((record) => record.instant === instant)) continue
    added.push({
      instant,
      state: 'quiet',
      outcome: 'quiet',
      report: 'missed recurrence reconciled without publication; no candidate was selected',
      schedule: recurrence,
      updatedAt: nowIso,
    })
  }
  for (const record of added) {
    await writeJsonFile(tokenomicsWindowFile(context.checkoutPath, record.instant), record)
  }
  return {
    ok: true,
    action: 'recover',
    records: okRecords([...records, ...added]),
    discarded: added.map((record) => record.instant),
  }
}

export async function executeTokenomicsWindow(
  request: Request,
  context: TokenomicsWindowContext,
): Promise<TokenomicsWindowResult> {
  const auth = authorize(context)
  if ('ok' in auth) return auth
  if (!isRecord(request) || typeof request.action !== 'string') {
    return failure(
      'arguments',
      'Pass one of the tokenomics_window actions: claim, freeze, complete, recover, read',
    )
  }
  const lock = join(tokenomicsWindowDirectory(context.checkoutPath), '.state')
  try {
    if (request.action === 'read') {
      return {
        ok: true,
        action: 'read',
        records: await readTokenomicsWindowRecords(context.checkoutPath),
      }
    }
    return await withStateLock(lock, async () => {
      const records = await readTokenomicsWindowRecords(context.checkoutPath)
      switch (request.action) {
        case 'claim':
          return claimWindow(request, context, auth.recurrence, records)
        case 'freeze':
          return freezeWindow(request, context, records)
        case 'complete':
          return completeWindow(request, context, records)
        case 'recover':
          return recoverWindows(context, auth.recurrence, records)
        default:
          return failure(
            'action',
            'Unknown tokenomics_window action; use one of: claim, freeze, complete, recover, read',
          )
      }
    })
  } catch {
    return failure(
      'journal',
      'The tokenomics window journal could not be read or written; inspect .dsh/backlog/tokenomics/ and retry',
    )
  }
}

/** Terminally withhold a frozen pending window after a definitive pre-send refusal. */
export async function recordTokenomicsRejection(input: {
  readonly checkoutPath: string
  readonly occurrence?: string
  readonly runId?: string
  readonly reason: string
  readonly diagnostics?: readonly string[]
}): Promise<TokenomicsWindowResult> {
  const lock = join(tokenomicsWindowDirectory(input.checkoutPath), '.state')
  try {
    return await withStateLock(lock, async () => {
      const records = await readTokenomicsWindowRecords(input.checkoutPath)
      const occurrence = input.occurrence?.trim()
      const runId = input.runId?.trim()
      if (occurrence === undefined && runId === undefined) {
        return failure(
          'no-window',
          'A terminal rejection must identify the frozen occurrence or logical run identity',
        )
      }
      const candidates = records.filter(
        (record) =>
          record.state === 'pending' &&
          record.selection !== undefined &&
          (occurrence !== undefined
            ? record.selection.occurrence === occurrence
            : runId !== undefined &&
              (record.selection.runId === runId || record.owner?.runId === runId)),
      )
      const record = candidates.length === 1 ? candidates[0] : undefined
      if (record === undefined) {
        return failure(
          'no-window',
          'There is no single matching pending tokenomics window to withhold',
        )
      }
      if (record.selection === undefined) {
        return failure('no-window', 'The pending tokenomics window has no frozen selection')
      }
      if (await defaultConfirmed(input.checkoutPath, record.selection)) {
        return failure(
          'confirmed',
          'The frozen tokenomics intent is already confirmed; the window stays pending and must be completed as published',
        )
      }
      const publication = await readPublication(input.checkoutPath, TOKENOMICS_JOB)
      if (
        publication?.pending?.[record.selection.fingerprint] !== undefined ||
        (publication?.pendingEvents ?? []).some(
          (entry) =>
            entry.fingerprint === record.selection?.fingerprint &&
            entry.occurrence === record.selection?.occurrence,
        )
      ) {
        return failure(
          'external-write',
          'A tokenomics publication write may already have been sent; the window stays pending and must be reconciled instead of withheld',
        )
      }
      const withheld: TokenomicsWindowRecord = {
        ...record,
        state: 'withheld',
        outcome: 'withheld',
        rejection: input.reason.slice(0, 300),
        rejectionDiagnostics: (input.diagnostics ?? [input.reason]).map((line) =>
          line.slice(0, 300),
        ),
        updatedAt: new Date().toISOString(),
      }
      await writeJsonFile(tokenomicsWindowFile(input.checkoutPath, record.instant), withheld)
      return {
        ok: true,
        action: 'complete',
        record: withheld,
        records: okRecords(
          records.map((entry) => (entry.instant === record.instant ? withheld : entry)),
        ),
      }
    })
  } catch {
    return failure(
      'journal',
      'The tokenomics window rejection could not be recorded; inspect .dsh/backlog/tokenomics/ and retry',
    )
  }
}

export interface TokenomicsWindowSeams {
  readonly resolveRoot: (exec: ToolRunContext) => string
  readonly readConfig: (root: string) => BacklogConfig
  readonly mainRoot: (exec: ToolRunContext) => string | undefined
  readonly callerPrompt: (exec: ToolRunContext) => string | undefined | Promise<string | undefined>
  readonly now: () => number
  readonly runStart?: (exec: ToolRunContext) => number
  readonly callerSessionId?: (exec: ToolRunContext) => string | undefined
  readonly confirmed?: (intent: TokenomicsFrozenIntent) => Promise<boolean>
}

function requestFromArgs(args: unknown): Request | undefined {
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
    if (
      typeof args.runId !== 'string' ||
      typeof args.attempt !== 'string' ||
      !isRecord(args.intent)
    )
      return undefined
    return {
      action,
      runId: args.runId,
      attempt: args.attempt,
      intent: args.intent as unknown as TokenomicsFrozenIntent,
    }
  }
  if (action === 'complete') {
    if (
      typeof args.runId !== 'string' ||
      typeof args.attempt !== 'string' ||
      !['published', 'quiet', 'withheld'].includes(String(args.outcome))
    ) {
      return undefined
    }
    if (
      args.followUps !== undefined &&
      (!Array.isArray(args.followUps) || !args.followUps.every(isFollowUpRecord))
    ) {
      return undefined
    }
    return {
      action,
      runId: args.runId,
      attempt: args.attempt,
      outcome: args.outcome as WindowOutcome,
      ...(typeof args.instant === 'number' ? { instant: args.instant } : {}),
      ...(typeof args.report === 'string' ? { report: args.report } : {}),
      ...(typeof args.reason === 'string' ? { reason: args.reason } : {}),
      ...(args.followUps === undefined ? {} : { followUps: args.followUps }),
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

export function buildTokenomicsWindowTool(seams: TokenomicsWindowSeams): ToolDefinition {
  return {
    name: 'tokenomics_window',
    description:
      'Manage the private tokenomics observation window before and after publication. Actions: claim the derived scheduled window, freeze the complete publication intent atomically, complete as quiet from claimed or published/withheld from a frozen pending window, recover missed recurrence periods, or read the journal. Only the scheduled tokenomics job may call it.',
    parameters: {
      type: 'object',
      additionalProperties: true,
      properties: {
        action: { type: 'string', enum: ['claim', 'freeze', 'complete', 'recover', 'read'] },
        runId: { type: 'string' },
        attempt: { type: 'string' },
        leaseTtlMs: { type: 'number' },
        report: { type: 'string' },
        instant: { type: 'number' },
        outcome: { type: 'string', enum: ['published', 'quiet', 'withheld'] },
        reason: { type: 'string' },
        intent: { type: 'object', additionalProperties: true },
        followUps: {
          type: 'array',
          items: { type: 'object', additionalProperties: true },
        },
      },
      required: ['action'],
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      const request = requestFromArgs(args)
      if (request === undefined) {
        return failure(
          'arguments',
          'Pass a valid tokenomics_window action with its required fields',
        )
      }
      try {
        const callerRoot = seams.resolveRoot(exec)
        const config = seams.readConfig(callerRoot)
        const boundRoot = seams.mainRoot(exec)
        if (boundRoot === undefined) {
          return failure(
            'unbound-project',
            'Run backlog_admin action "bootstrap" so the tokenomics job has its bound main project',
          )
        }
        const context: TokenomicsWindowContext = {
          checkoutPath: callerRoot,
          config,
          callerPrompt: (await seams.callerPrompt(exec)) ?? '',
          boundRoot,
          now: seams.now(),
          ...(seams.runStart === undefined ? {} : { runStart: seams.runStart(exec) }),
          ...(seams.callerSessionId === undefined
            ? {}
            : { callerSessionId: seams.callerSessionId(exec) }),
          ...(seams.confirmed === undefined ? {} : { confirmed: seams.confirmed }),
        }
        return await executeTokenomicsWindow(request, context)
      } catch {
        return failure(
          'host-input',
          'The tokenomics window inputs could not be read; restore the Host configuration and retry',
        )
      }
    },
  }
}
