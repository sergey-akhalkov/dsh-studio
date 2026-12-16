import { createHash } from 'node:crypto'
import type { BacklogConfig } from './config.js'
import { isAppLogin } from './github.js'
import {
  type Baseline,
  type Candidate,
  type CandidateEntry,
  type FindingType,
  PERFORMANCE_JOB,
  PERFORMANCE_LABEL,
  type PerformanceWindowRecord,
  type Ranking,
  type ResourceImpact,
  type SupportedRange,
} from './performance-contract.js'
import {
  measurementGapQualifies,
  type RankedMeasurementGap,
  rankMeasurementGaps,
} from './performance-ranking.js'
import { readPerformanceWindowRecords } from './performance-window.js'
import { fingerprintOf, publishableLabelConflict } from './publisher.js'

/**
 * Performance publication decisions: canonical identity and titles, the frozen
 * intent guard, existing-work reconciliation, optimization-first selection,
 * the ordered public body contract, recurrence comments, and private follow-up
 * verification. The shared publisher remains free of performance ranking logic.
 */

export const OPTIMIZE_TITLE_PREFIX = '[Performance][Optimize] '
export const MEASURE_TITLE_PREFIX = '[Performance][Measure] '

/** Collapse whitespace and lowercase one identity part. */
export function normalizeIdentityPart(value: string): string {
  return value.trim().replace(/\s+/gu, ' ').toLowerCase()
}

/** Collapse display whitespace without changing its case. */
export function collapseWhitespace(value: string): string {
  return value.trim().replace(/\s+/gu, ' ')
}

/** Stable identity from finding type, component, and normalized mechanism or missing measurement. */
export function canonicalFindingIdentity(input: {
  readonly type: FindingType
  readonly component: string
  readonly mechanism?: string
  readonly missingMeasurement?: string
}): string {
  const part = canonicalPartOf(input)
  return `${input.type}:${normalizeIdentityPart(input.component)}:${normalizeIdentityPart(part)}`
}

function canonicalPartOf(input: {
  readonly type: FindingType
  readonly mechanism?: string
  readonly missingMeasurement?: string
}): string {
  const part = input.type === 'optimization' ? input.mechanism : input.missingMeasurement
  if (part === undefined || part.trim() === '') {
    throw new Error(
      `performance publication: a ${input.type} finding needs its ${input.type === 'optimization' ? 'mechanism' : 'missing measurement'}`,
    )
  }
  return part
}

/** Canonical title of both finding types; dates, counts, ranks, and versions never enter it. */
export function canonicalTitleFor(input: {
  readonly type: FindingType
  readonly component: string
  readonly mechanism?: string
  readonly missingMeasurement?: string
}): string {
  const prefix = input.type === 'optimization' ? OPTIMIZE_TITLE_PREFIX : MEASURE_TITLE_PREFIX
  return `${prefix}${collapseWhitespace(input.component)} - ${collapseWhitespace(canonicalPartOf(input))}`
}

/** The shared publisher fingerprint of one performance title. */
export function performanceFingerprint(title: string): string {
  return fingerprintOf(PERFORMANCE_JOB, title)
}

/** SHA-256 hex digest of one text. */
export function digestText(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** Digest of the exact body text passed to the publisher (before its hidden marker). */
export function publicationBodyDigest(body: string): string {
  return digestText(body)
}

/** Canonical metadata string of one publication intent (session run ids stay outside it). */
export function publicationMetadata(input: {
  readonly jobId?: string
  readonly title: string
  readonly labels?: readonly string[]
  readonly occurrence: string
}): string {
  return JSON.stringify({
    job: input.jobId ?? PERFORMANCE_JOB,
    title: input.title.trim(),
    labels: [...new Set(input.labels ?? [])].sort(),
    occurrence: input.occurrence,
  })
}

/** Digest of the frozen metadata: job, canonical title, draft labels, occurrence. */
export function publicationMetadataDigest(input: {
  readonly jobId?: string
  readonly title: string
  readonly labels?: readonly string[]
  readonly occurrence: string
}): string {
  return digestText(publicationMetadata(input))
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

export interface PerformancePublishGuardInput {
  readonly root: string
  readonly config: BacklogConfig
  readonly jobId: string
  readonly title: string
  readonly body: string
  readonly labels?: readonly string[]
  readonly occurrence?: string
  readonly runId?: string
  readonly logicalRunId?: string
  readonly callerSessionId?: string
  readonly now?: number
}

function ownerRefusal(
  record: PerformanceWindowRecord,
  input: PerformancePublishGuardInput,
): string | undefined {
  const owner = record.owner
  if (owner === undefined) {
    return 'the pending performance window has no active owner; claim it again before publishing'
  }
  const now = input.now ?? Date.now()
  if (
    (owner.sessionId !== undefined || input.callerSessionId !== undefined) &&
    (record.leaseExpiresAt ?? 0) <= now
  ) {
    return 'the performance window claim lease expired; claim the window again to take over its frozen intent before publishing'
  }
  if (
    input.callerSessionId !== undefined &&
    owner.sessionId !== undefined &&
    owner.sessionId !== input.callerSessionId
  ) {
    return 'the performance window is owned by another session; claim it after the lease expires to replay the frozen intent'
  }
  const selection = record.selection
  if (
    input.logicalRunId !== undefined &&
    selection !== undefined &&
    input.logicalRunId !== selection.runId
  ) {
    return 'the publication logical run id does not match the frozen performance decision'
  }
  return undefined
}

/** The stored label order of the unique matching pending intent, when present. */
export async function performanceFrozenLabels(
  input: PerformancePublishGuardInput,
): Promise<readonly string[] | undefined> {
  if (input.jobId !== PERFORMANCE_JOB) return undefined
  const located = await locateFrozenIntent(input)
  if (!located.ok || located.located.matches.length !== 1) return undefined
  return located.located.matches[0]?.selection?.labels
}

/** The shared approval-label collision remedy for the enabled performance job. */
export function performanceLabelConflict(config: BacklogConfig): string | undefined {
  const performance = config.jobs.find((job) => job.id === PERFORMANCE_JOB)
  if (performance?.enabled !== true) return undefined
  for (const key of ['approval', 'explore', 'propose', 'apply'] as const) {
    if (config.labels[key].trim().toLowerCase() === PERFORMANCE_LABEL) {
      return `Set labels.${key} in .dsh/backlog.json to a label other than "${PERFORMANCE_LABEL}"; the enabled performance-tuning job requires "${PERFORMANCE_LABEL}" as its draft label, and the publisher drops a draft label equal to labels.${key}`
    }
  }
  return undefined
}

interface LocatedIntent {
  readonly pending: readonly PerformanceWindowRecord[]
  readonly matches: readonly PerformanceWindowRecord[]
}

async function locateFrozenIntent(
  input: PerformancePublishGuardInput,
): Promise<
  | { readonly ok: true; readonly located: LocatedIntent }
  | { readonly ok: false; readonly reason: string }
> {
  const occurrence = input.occurrence?.trim() || input.runId?.trim() || ''
  if (occurrence === '') {
    return { ok: false, reason: 'a performance publication requires the frozen occurrence' }
  }
  let records: readonly PerformanceWindowRecord[]
  try {
    records = await readPerformanceWindowRecords(input.root)
  } catch (error) {
    return {
      ok: false,
      reason: `the performance window journal could not be read (${error instanceof Error ? error.message : String(error)})`,
    }
  }
  const fingerprint = fingerprintOf(PERFORMANCE_JOB, input.title)
  const title = input.title.trim()
  const bodyDigest = publicationBodyDigest(input.body)
  const metadataDigest = publicationMetadataDigest({
    jobId: PERFORMANCE_JOB,
    title: input.title,
    labels: input.labels ?? [],
    occurrence,
  })
  const pending = records.filter(
    (record) => record.state === 'pending' && record.selection !== undefined,
  )
  const matches = pending.filter(
    (record) =>
      record.selection?.fingerprint === fingerprint &&
      record.selection.title === title &&
      record.selection.occurrence === occurrence &&
      record.selection.bodyDigest === bodyDigest &&
      record.selection.metadataDigest === metadataDigest,
  )
  return { ok: true, located: { pending, matches } }
}

/**
 * Refuse a performance publication that does not match a pending frozen intent.
 * Other jobs pass through untouched. The check reads only the private journal,
 * before any token or GitHub call, and returns one reason string on refusal.
 */
/** Whether draft labels can be published by the enabled performance job under this config. */
export function performanceDraftLabelsConflict(
  config: BacklogConfig,
  rawLabels: readonly string[],
): string | undefined {
  const conflict = performanceLabelConflict(config)
  if (conflict !== undefined) return conflict
  if (rawLabels.some((label) => label.trim() === '' || label !== label.trim())) {
    return 'draft labels must be non-empty trimmed strings'
  }
  for (const label of rawLabels) {
    const conflict = publishableLabelConflict(label, config.labels.approval)
    if (conflict !== undefined) return conflict
  }
  if (!rawLabels.includes(PERFORMANCE_LABEL)) {
    const variant = rawLabels.some((label) => label.trim().toLowerCase() === PERFORMANCE_LABEL)
    return variant
      ? `rename the draft label "${PERFORMANCE_LABEL}" to the exact lower-case "${PERFORMANCE_LABEL}" required by the publisher`
      : `a performance publication requires the "${PERFORMANCE_LABEL}" draft label`
  }
  if (
    rawLabels.filter((label) => label.toLowerCase() === PERFORMANCE_LABEL).length !== 1 ||
    rawLabels.filter((label) => label === PERFORMANCE_LABEL).length !== 1
  ) {
    return `the "${PERFORMANCE_LABEL}" draft label must appear once in its exact lower-case form`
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

function performanceDraftLabelRefusal(input: PerformancePublishGuardInput): string | undefined {
  return performanceDraftLabelsConflict(input.config, input.labels ?? [])
}

export async function performancePublishGuard(
  input: PerformancePublishGuardInput,
): Promise<string | undefined> {
  if (input.jobId !== PERFORMANCE_JOB) return undefined
  const refuse = (reason: string): string => `backlog publish: ${reason}; nothing was sent`
  const labelRefusal = performanceDraftLabelRefusal(input)
  if (labelRefusal !== undefined) return refuse(labelRefusal)
  const located = await locateFrozenIntent(input)
  if (!located.ok) return refuse(located.reason)
  const { pending, matches } = located.located
  if (matches.length === 1) {
    const refusal = ownerRefusal(matches[0] as PerformanceWindowRecord, input)
    return refusal === undefined ? undefined : refuse(refusal)
  }
  if (matches.length > 1) {
    return refuse(
      'more than one pending performance window matches this intent; reconcile the journal before publishing',
    )
  }
  if (pending.length === 0) {
    return refuse(
      'no frozen performance publication intent exists; freeze the selected finding with performance_window action "freeze" before publishing',
    )
  }
  return refuse(
    'the draft does not match the frozen performance publication intent; retry the frozen intent or keep the rejection private',
  )
}

const ALLOWED_OPERATIONS: Readonly<Record<string, readonly string[]>> = {
  create: ['create', 'confirm-create'],
  comment: ['comment'],
  reopen: ['reopen', 'comment'],
}

/** Refuse an actual publisher operation that contradicts the frozen intent kind. */
export async function performanceOperationGuard(
  input: PerformancePublishGuardInput & { readonly operation: string; readonly issue?: number },
): Promise<string | undefined> {
  if (input.jobId !== PERFORMANCE_JOB) return undefined
  const refuse = (reason: string): string => `backlog publish: ${reason}; nothing was sent`
  const labelRefusal = performanceDraftLabelRefusal(input)
  if (labelRefusal !== undefined) return refuse(labelRefusal)
  const located = await locateFrozenIntent(input)
  if (!located.ok) return refuse(located.reason)
  const { pending, matches } = located.located
  if (matches.length !== 1) {
    if (pending.length === 0) {
      return refuse('no frozen performance publication intent exists for this operation')
    }
    return refuse('the concrete publication operation does not match one frozen intent')
  }
  const intent = matches[0]?.selection
  if (intent === undefined) return refuse('the frozen intent is unreadable')
  const ownershipRefusal = ownerRefusal(matches[0] as PerformanceWindowRecord, input)
  if (ownershipRefusal !== undefined) return refuse(ownershipRefusal)
  if (!(ALLOWED_OPERATIONS[intent.intent] ?? []).includes(input.operation)) {
    return refuse(
      `the frozen publication intent is "${intent.intent}", which does not allow the concrete "${input.operation}" operation`,
    )
  }
  return undefined
}

export interface ExistingIssue {
  readonly number: number
  readonly title: string
  readonly body?: string
  readonly author?: string
  readonly appAuthor?: boolean
  readonly state?: 'OPEN' | 'CLOSED'
  readonly labels?: readonly string[]
  readonly type?: FindingType
  readonly interval?: string
  readonly acceptance?: readonly string[]
  readonly association?: 'certain' | 'uncertain'
  readonly url?: string
}

export interface ExistingChange {
  readonly name: string
  readonly type?: FindingType
  readonly component?: string
  readonly mechanism?: string
  readonly interval?: string
  readonly coverage: 'full' | 'partial'
  readonly association?: 'certain' | 'uncertain'
  readonly acceptance?: readonly string[]
  readonly remainder?: {
    readonly mechanism: string
    readonly acceptance: readonly string[]
    readonly verified: boolean
    /** Confirmed observed cost of the remainder measurement itself. */
    readonly exposureMs?: number
    readonly knownDurationsMs?: number
    readonly blockedDecision?: string
    readonly checkedSources?: readonly string[]
  }
}

export interface ExistingPullRequest {
  readonly number: number
  readonly title: string
  readonly body?: string
  readonly type?: FindingType
  readonly component?: string
  readonly mechanism?: string
  readonly interval?: string
  readonly acceptance?: readonly string[]
  readonly association?: 'certain' | 'uncertain'
}

export interface ExistingPrivateRecord {
  readonly id: string
  readonly type?: FindingType
  readonly component: string
  readonly mechanism: string
  readonly interval?: string
  readonly acceptance?: readonly string[]
  readonly coverage?: 'full' | 'partial'
  readonly issue?: number
  readonly association?: 'certain' | 'uncertain'
  readonly remainder?: {
    readonly mechanism: string
    readonly acceptance: readonly string[]
    readonly verified: boolean
    /** Confirmed observed cost of the remainder measurement itself. */
    readonly exposureMs?: number
    readonly knownDurationsMs?: number
    readonly blockedDecision?: string
    readonly checkedSources?: readonly string[]
  }
}

export interface ExistingWork {
  readonly issues?: readonly ExistingIssue[]
  readonly activeChanges?: readonly ExistingChange[]
  readonly pullRequests?: readonly ExistingPullRequest[]
  readonly privateRecords?: readonly ExistingPrivateRecord[]
  readonly appLogin?: string
}

export type ReconciliationStatus =
  | 'eligible'
  | 'covered'
  | 'uncovered-remainder'
  | 'foreign-equivalent'
  | 'uncertain'

export interface ReconciliationResult {
  readonly candidateId: string
  readonly identity: string
  readonly status: ReconciliationStatus
  readonly action: 'create' | 'comment' | 'reopen' | 'none'
  readonly canonicalIssue?: number
  readonly canonicalTitle?: string
  readonly canonicalFingerprint?: string
  readonly relatedMeasurementIssue?: number
  readonly coverage: 'full' | 'partial' | 'none'
  readonly reason: string
  readonly references: readonly string[]
  readonly uncoveredRemainder?: {
    readonly mechanism: string
    readonly acceptance: readonly string[]
    readonly exposureMs?: number
    readonly knownDurationsMs?: number
    readonly blockedDecision?: string
    readonly checkedSources?: readonly string[]
  }
}

function findingPart(candidate: Pick<Candidate, 'type' | 'mechanism' | 'gap'>): string {
  return candidate.type === 'measurement-gap'
    ? (candidate.gap?.missingMeasurement ?? candidate.mechanism)
    : candidate.mechanism
}

function mentions(text: string, part: string): boolean {
  const normalizedText = normalizeIdentityPart(text)
  const normalizedPart = normalizeIdentityPart(part)
  return normalizedPart !== '' && normalizedText.includes(normalizedPart)
}

/** Token-boundary match so interval 7d never matches 17d. */
function mentionsInterval(text: string, interval: string): boolean {
  const normalizedText = normalizeIdentityPart(text)
  const normalizedInterval = normalizeIdentityPart(interval)
  if (normalizedInterval === '') return false
  const escaped = normalizedInterval.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'u').test(normalizedText)
}

/** Token-boundary match for a full acceptance criterion (p95<=200 must not match p95<=2000). */
function mentionsCriterion(text: string, criterion: string): boolean {
  const normalizedText = normalizeIdentityPart(text)
  const normalizedCriterion = normalizeIdentityPart(criterion)
  if (normalizedCriterion === '') return false
  const escaped = normalizedCriterion.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  return new RegExp(`(?<![a-z0-9])(?<!\\.\\d)${escaped}(?![a-z0-9]|\\.\\d)`, 'u').test(
    normalizedText,
  )
}

function issueAppOwned(
  issue: ExistingIssue,
  existing: {
    readonly appLogin?: string
  },
): boolean {
  return (
    issue.appAuthor === true ||
    (existing.appLogin !== undefined &&
      issue.author !== undefined &&
      isAppLogin(issue.author, existing.appLogin))
  )
}

function parseCanonicalTitle(
  title: string,
):
  | { readonly type: FindingType; readonly component: string; readonly mechanism: string }
  | undefined {
  const match = /^\[Performance\]\[(Optimize|Measure)\] (.+) - (.+)$/u.exec(title.trim())
  if (match === null) return undefined
  const [, kind, component, mechanism] = match
  if (kind === undefined || component === undefined || mechanism === undefined) return undefined
  return {
    type: kind === 'Optimize' ? 'optimization' : 'measurement-gap',
    component: normalizeIdentityPart(component),
    mechanism: normalizeIdentityPart(mechanism),
  }
}

const MECHANISM_STOP_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'the',
  'of',
  'to',
  'in',
  'for',
  'measure',
  'reduce',
  'eliminate',
  'fix',
  'optimize',
  'latency',
])

/** Whether two mechanism phrases name the same significant words without a conflicting concept. */
function mechanismsEquivalent(left: string, right: string): boolean {
  if (left === right) return true
  const words = (value: string): readonly string[] =>
    normalizeIdentityPart(value)
      .split(/[^a-z0-9]+/u)
      .filter((word) => word.length > 1 && !MECHANISM_STOP_WORDS.has(word))
  const leftWords = new Set(words(left))
  const rightWords = new Set(words(right))
  if (leftWords.size === 0 || rightWords.size === 0) return false
  if (leftWords.size !== rightWords.size) return false
  return [...leftWords].every((word) => rightWords.has(word))
}

function canonicalTitleOfCandidate(candidate: Candidate): string {
  const part = findingPart(candidate)
  return canonicalTitleFor({
    type: candidate.type,
    component: candidate.component,
    ...(candidate.type === 'optimization'
      ? { mechanism: candidate.mechanism }
      : { missingMeasurement: part }),
  })
}

function criteriaMatch(
  entry: {
    readonly interval?: string
    readonly acceptance?: readonly string[]
  },
  candidate: Candidate,
): boolean {
  if (entry.interval !== undefined) {
    if (
      candidate.interval === undefined ||
      normalizeIdentityPart(entry.interval) !== normalizeIdentityPart(candidate.interval)
    ) {
      return false
    }
  }
  if (entry.acceptance !== undefined && entry.acceptance.length > 0) {
    const acceptance = candidate.acceptance ?? candidate.gap?.acceptance
    if (acceptance === undefined) return false
    const left = entry.acceptance.map(normalizeIdentityPart).sort()
    const right = [...acceptance].map(normalizeIdentityPart).sort()
    if (left.length !== right.length || left.some((value, index) => value !== right[index])) {
      return false
    }
  }
  return true
}

/**
 * Criteria are confirmed either by structured fields or, for content-bearing
 * records (issues and PRs), by the text itself. Missing fields never act as a
 * wildcard when the candidate states criteria.
 */
function criteriaConfirmed(
  entry: {
    readonly interval?: string
    readonly acceptance?: readonly string[]
  },
  candidate: Candidate,
  text: string | undefined,
): boolean {
  const entryAcceptance =
    entry.acceptance === undefined || entry.acceptance.length === 0 ? undefined : entry.acceptance
  const normalizedEntry = {
    ...entry,
    ...(entryAcceptance === undefined
      ? { acceptance: undefined }
      : { acceptance: entryAcceptance }),
  }
  const entryInterval = entry.interval?.trim() === '' ? undefined : entry.interval
  if (!criteriaMatch({ ...normalizedEntry, interval: entryInterval }, candidate)) return false
  if (entryInterval === undefined && candidate.interval !== undefined) {
    if (text === undefined || !mentionsInterval(text, candidate.interval)) return false
  }
  const acceptance = candidate.acceptance ?? candidate.gap?.acceptance
  if (entryAcceptance === undefined && acceptance !== undefined && acceptance.length > 0) {
    if (text === undefined) return false
    if (!acceptance.every((criterion) => mentionsCriterion(text, criterion))) return false
  }
  return true
}

function issueMatches(candidate: Candidate, issue: ExistingIssue): boolean {
  const parsed = parseCanonicalTitle(issue.title)
  const component = normalizeIdentityPart(candidate.component)
  const part = normalizeIdentityPart(findingPart(candidate))
  if (parsed !== undefined) {
    if (
      parsed.type !== candidate.type ||
      parsed.component !== component ||
      !mechanismsEquivalent(parsed.mechanism, part)
    ) {
      return false
    }
    if (issue.type !== undefined && issue.type !== candidate.type) return false
    return criteriaConfirmed(issue, candidate, `${issue.title}\n${issue.body ?? ''}`)
  }
  const text = `${issue.title}\n${issue.body ?? ''}`
  if (!mentions(text, candidate.component) || !mentions(text, part)) return false
  if (issue.type !== undefined && issue.type !== candidate.type) return false
  const normalizedText = text.toLowerCase()
  if (
    candidate.type === 'optimization' &&
    (normalizedText.includes('[performance][measure]') ||
      normalizedText.includes('measurement-gap'))
  ) {
    return false
  }
  if (candidate.type === 'measurement-gap' && normalizedText.includes('[performance][optimize]')) {
    return false
  }
  return criteriaConfirmed(issue, candidate, text)
}

/**
 * Reconcile one candidate with existing issues, active changes, pull requests,
 * and private records by type, component, interval, mechanism, and acceptance
 * criteria. Full coverage suppresses a duplicate; a proven uncovered remainder
 * stays eligible.
 */
export function reconcilePerformanceCandidate(
  candidate: Candidate,
  existing: ExistingWork,
): ReconciliationResult {
  const part = findingPart(candidate)
  const identity = canonicalFindingIdentity({
    type: candidate.type,
    component: candidate.component,
    ...(candidate.type === 'optimization'
      ? { mechanism: candidate.mechanism }
      : { missingMeasurement: part }),
  })
  const component = normalizeIdentityPart(candidate.component)
  const normalizedPart = normalizeIdentityPart(part)
  const allIssues = existing.issues ?? []
  const relatedMeasurement =
    candidate.type === 'optimization'
      ? allIssues.find((issue) => {
          const parsed = parseCanonicalTitle(issue.title)
          return (
            parsed !== undefined &&
            parsed.type === 'measurement-gap' &&
            parsed.component === component &&
            normalizedPart !== '' &&
            mechanismsEquivalent(parsed.mechanism, normalizedPart)
          )
        })
      : undefined
  const relatedFields =
    relatedMeasurement === undefined
      ? {}
      : {
          relatedMeasurementIssue: relatedMeasurement.number,
          references: [`measurement:#${String(relatedMeasurement.number)}`],
        }
  // A canonical issue with the same fingerprint but different interval or
  // acceptance criteria cannot receive a second issue and cannot be commented
  // on without conflating the criteria: suppress this window and let selection
  // move to the next eligible candidate.
  const candidateFingerprint = performanceFingerprint(canonicalTitleOfCandidate(candidate))
  for (const issue of allIssues) {
    if (parseCanonicalTitle(issue.title) === undefined) continue
    if (performanceFingerprint(issue.title) !== candidateFingerprint) continue
    if (criteriaConfirmed(issue, candidate, `${issue.title}\n${issue.body ?? ''}`)) continue
    const appOwned = issueAppOwned(issue, existing)
    return {
      candidateId: candidate.id,
      identity,
      status: appOwned ? 'covered' : 'foreign-equivalent',
      action: 'none',
      canonicalIssue: issue.number,
      canonicalTitle: issue.title,
      canonicalFingerprint: candidateFingerprint,
      coverage: 'full',
      reason: `existing canonical issue #${String(issue.number)} has different interval or acceptance criteria; its fingerprint cannot be published again in this window`,
      references: [`issue:#${String(issue.number)}`],
      ...relatedFields,
    }
  }
  // Conflicting canonical PR criteria suppress before a matching issue could
  // return an eligible comment or reopen.
  for (const pull of existing.pullRequests ?? []) {
    const parsed = parseCanonicalTitle(pull.title)
    if (parsed === undefined) continue
    if (performanceFingerprint(pull.title) !== candidateFingerprint) continue
    if (criteriaConfirmed(pull, candidate, `${pull.title}\n${pull.body ?? ''}`)) continue
    return {
      candidateId: candidate.id,
      identity,
      status: 'covered',
      action: 'none',
      coverage: 'full',
      reason: `existing canonical pull request #${String(pull.number)} has different interval or acceptance criteria; its fingerprint cannot be published again in this window`,
      references: [`pr:#${String(pull.number)}`],
      ...relatedFields,
    }
  }
  const issues = allIssues.filter((issue) => issueMatches(candidate, issue))
  for (const issue of issues) {
    const linkReferences =
      relatedMeasurement === undefined
        ? [`issue:#${String(issue.number)}`]
        : [`issue:#${String(issue.number)}`, `measurement:#${String(relatedMeasurement.number)}`]
    if (issue.association === 'uncertain') {
      return {
        candidateId: candidate.id,
        identity,
        status: 'uncertain',
        action: 'none',
        coverage: 'none',
        reason: `association with issue #${String(issue.number)} is uncertain; keep the association private`,
        references: linkReferences,
        ...relatedFields,
      }
    }
    const appOwned = issueAppOwned(issue, existing)
    if (!appOwned) {
      return {
        candidateId: candidate.id,
        identity,
        status: 'foreign-equivalent',
        action: 'none',
        canonicalIssue: issue.number,
        canonicalTitle: issue.title,
        canonicalFingerprint: performanceFingerprint(issue.title),
        coverage: 'full',
        reason: `equivalent issue #${String(issue.number)} is owned by another author; preserve it and suppress duplication`,
        references: [`issue:#${String(issue.number)}`],
        ...relatedFields,
      }
    }
    if (parseCanonicalTitle(issue.title) === undefined) {
      return {
        candidateId: candidate.id,
        identity,
        status: 'covered',
        action: 'none',
        coverage: 'full',
        reason: `app-authored equivalent issue #${String(issue.number)} is not a canonical performance title; keep the association private and do not comment or reopen it`,
        references: linkReferences,
        ...relatedFields,
      }
    }
    const closed = issue.state === 'CLOSED'
    return {
      candidateId: candidate.id,
      identity,
      status: 'eligible',
      action: closed ? 'reopen' : 'comment',
      canonicalIssue: issue.number,
      canonicalTitle: issue.title,
      canonicalFingerprint: performanceFingerprint(issue.title),
      coverage: 'full',
      reason: closed
        ? `canonical issue #${String(issue.number)} is closed; reopen it for a new unconfirmed occurrence`
        : `canonical issue #${String(issue.number)} is open; add one new occurrence comment`,
      references: linkReferences,
      ...relatedFields,
    }
  }
  const pullMatches = (pull: ExistingPullRequest): boolean => {
    const text = `${pull.title}\n${pull.body ?? ''}`
    const parsed = parseCanonicalTitle(pull.title)
    const textType =
      candidate.type === 'optimization'
        ? /optimi[sz]/iu.test(text)
          ? 'optimization'
          : undefined
        : /measur/iu.test(text)
          ? 'measurement-gap'
          : undefined
    const type = parsed?.type ?? pull.type ?? textType
    if (type !== candidate.type) return false
    const pullComponent =
      parsed?.component ??
      (pull.component === undefined
        ? mentions(text, candidate.component)
          ? component
          : undefined
        : normalizeIdentityPart(pull.component))
    if (pullComponent !== component) return false
    const pullMechanism =
      parsed?.mechanism ??
      (pull.mechanism === undefined
        ? mentions(text, part)
          ? normalizedPart
          : undefined
        : normalizeIdentityPart(pull.mechanism))
    if (pullMechanism === undefined || !mechanismsEquivalent(pullMechanism, normalizedPart)) {
      return false
    }
    return criteriaConfirmed(pull, candidate, text)
  }
  // Same-fingerprint canonical PR with conflicting criteria suppresses like an issue.
  for (const pull of existing.pullRequests ?? []) {
    const parsed = parseCanonicalTitle(pull.title)
    if (parsed === undefined) continue
    if (performanceFingerprint(pull.title) !== candidateFingerprint) continue
    if (criteriaConfirmed(pull, candidate, `${pull.title}\n${pull.body ?? ''}`)) continue
    return {
      candidateId: candidate.id,
      identity,
      status: 'covered',
      action: 'none',
      coverage: 'full',
      reason: `existing canonical pull request #${String(pull.number)} has different interval or acceptance criteria; its fingerprint cannot be published again in this window`,
      references: [`pr:#${String(pull.number)}`],
      ...relatedFields,
    }
  }
  // Full coverage from any PR blocks before partial remainders are considered.
  for (const pull of existing.pullRequests ?? []) {
    if (!pullMatches(pull)) continue
    if (pull.association === 'uncertain') {
      return {
        candidateId: candidate.id,
        identity,
        status: 'uncertain',
        action: 'none',
        coverage: 'none',
        reason: `association with pull request #${String(pull.number)} is uncertain; keep it private`,
        references: [`pr:#${String(pull.number)}`],
        ...relatedFields,
      }
    }
    return {
      candidateId: candidate.id,
      identity,
      status: 'covered',
      action: 'none',
      coverage: 'full',
      reason: `covered by pull request #${String(pull.number)} without an eligible canonical issue; suppress the duplicate`,
      references: [`pr:#${String(pull.number)}`],
      ...relatedFields,
    }
  }
  const privateMatches = (record: ExistingPrivateRecord): boolean =>
    (record.type === undefined || record.type === candidate.type) &&
    normalizeIdentityPart(record.component) === component &&
    normalizeIdentityPart(record.mechanism) === normalizedPart &&
    criteriaConfirmed(record, candidate, undefined)
  // Full private coverage also blocks before any partial remainder, regardless of order.
  for (const record of existing.privateRecords ?? []) {
    if (!privateMatches(record)) continue
    if (record.association === 'uncertain') {
      return {
        candidateId: candidate.id,
        identity,
        status: 'uncertain',
        action: 'none',
        coverage: 'none',
        reason: `association with private record ${record.id} is uncertain; keep it private`,
        references: [`private:${record.id}`],
        ...relatedFields,
      }
    }
    if ((record.coverage ?? 'full') === 'full') {
      return {
        candidateId: candidate.id,
        identity,
        status: 'covered',
        action: 'none',
        ...(record.issue === undefined ? {} : { canonicalIssue: record.issue }),
        coverage: 'full',
        reason: `already associated with private record ${record.id}; suppress the duplicate`,
        references: [`private:${record.id}`],
        ...relatedFields,
      }
    }
  }
  const matchesChange = (entry: ExistingChange): boolean =>
    (entry.type === undefined || entry.type === candidate.type) &&
    entry.component !== undefined &&
    normalizeIdentityPart(entry.component) === component &&
    entry.mechanism !== undefined &&
    mechanismsEquivalent(normalizeIdentityPart(entry.mechanism), normalizedPart) &&
    criteriaConfirmed(entry, candidate, undefined)
  const matchedChanges = (existing.activeChanges ?? [])
    .filter(matchesChange)
    .sort(
      (left, right) =>
        (left.coverage === right.coverage ? 0 : left.coverage === 'full' ? -1 : 1) ||
        left.name.localeCompare(right.name),
    )
  const remainderSuitable = (
    remainder: {
      readonly verified?: boolean
      readonly mechanism: string
      readonly acceptance: readonly string[]
      readonly exposureMs?: number
      readonly knownDurationsMs?: number
      readonly blockedDecision?: string
      readonly checkedSources?: readonly string[]
    },
    source: Candidate,
  ): boolean => {
    if (
      remainder.verified !== true ||
      remainder.mechanism.trim() === '' ||
      remainder.acceptance.length === 0 ||
      remainder.acceptance.some((criterion) => criterion.trim() === '')
    ) {
      return false
    }
    if (source.type !== 'measurement-gap') return true
    if (source.gap === undefined) return false
    if (remainder.exposureMs === undefined) return false
    return measurementGapQualifies({
      ...source.gap,
      exposureMs: remainder.exposureMs,
      knownDurationsMs: remainder.knownDurationsMs ?? remainder.exposureMs,
      ...(remainder.blockedDecision === undefined
        ? {}
        : { blockedDecision: remainder.blockedDecision }),
      ...(remainder.checkedSources === undefined
        ? {}
        : { checkedSources: remainder.checkedSources }),
      missingMeasurement: remainder.mechanism,
      acceptance: [...remainder.acceptance],
    })
  }
  const remainderCovered = (
    mechanism: string,
    acceptance: readonly string[],
  ): ReconciliationResult | undefined => {
    const remainderCandidate = {
      ...candidate,
      mechanism,
      acceptance,
      ...(candidate.gap === undefined
        ? {}
        : {
            gap: {
              ...candidate.gap,
              missingMeasurement: mechanism,
              acceptance: [...acceptance],
            },
          }),
    }
    const remainderIdentity = canonicalFindingIdentity({
      type: candidate.type,
      component: candidate.component,
      ...(candidate.type === 'optimization' ? { mechanism } : { missingMeasurement: mechanism }),
    })
    const remainderFingerprint = performanceFingerprint(
      canonicalTitleOfCandidate(remainderCandidate),
    )
    for (const issue of allIssues) {
      if (parseCanonicalTitle(issue.title) !== undefined) {
        if (performanceFingerprint(issue.title) === remainderFingerprint) {
          if (
            !criteriaConfirmed(issue, remainderCandidate, `${issue.title}\n${issue.body ?? ''}`)
          ) {
            return {
              candidateId: candidate.id,
              identity: remainderIdentity,
              status: issueAppOwned(issue, existing) ? 'covered' : 'foreign-equivalent',
              action: 'none',
              coverage: 'full',
              reason: `existing canonical issue #${String(issue.number)} has conflicting criteria for the remainder fingerprint`,
              references: [`issue:#${String(issue.number)}`],
              ...relatedFields,
            }
          }
        }
      }
      if (!issueMatches(remainderCandidate, issue)) continue
      const foreign = !issueAppOwned(issue, existing) && issue.association !== 'uncertain'
      return {
        candidateId: candidate.id,
        identity: remainderIdentity,
        status:
          issue.association === 'uncertain'
            ? 'uncertain'
            : foreign
              ? 'foreign-equivalent'
              : 'covered',
        action: 'none',
        coverage: issue.association === 'uncertain' ? 'none' : 'full',
        reason: `uncovered remainder is already covered by existing issue #${String(issue.number)}`,
        references: [`issue:#${String(issue.number)}`],
        ...relatedFields,
      }
    }
    for (const pull of existing.pullRequests ?? []) {
      const text = `${pull.title}\n${pull.body ?? ''}`
      const parsed = parseCanonicalTitle(pull.title)
      if (
        parsed !== undefined &&
        performanceFingerprint(pull.title) === remainderFingerprint &&
        !criteriaConfirmed(pull, remainderCandidate, text)
      ) {
        return {
          candidateId: candidate.id,
          identity: remainderIdentity,
          status: 'covered',
          action: 'none',
          coverage: 'full',
          reason: `existing canonical pull request #${String(pull.number)} has conflicting criteria for the remainder fingerprint`,
          references: [`pr:#${String(pull.number)}`],
          ...relatedFields,
        }
      }
      const type =
        parsed?.type ??
        pull.type ??
        (remainderCandidate.type === 'optimization'
          ? /optimi[sz]/iu.test(text)
            ? 'optimization'
            : undefined
          : /measur/iu.test(text)
            ? 'measurement-gap'
            : undefined)
      if (type !== remainderCandidate.type) continue
      const pullComponent =
        parsed?.component ??
        (pull.component === undefined
          ? mentions(text, remainderCandidate.component)
            ? component
            : undefined
          : normalizeIdentityPart(pull.component))
      if (pullComponent !== component) continue
      const pullMechanism =
        parsed?.mechanism ??
        (pull.mechanism === undefined
          ? mentions(text, mechanism)
            ? normalizeIdentityPart(mechanism)
            : undefined
          : normalizeIdentityPart(pull.mechanism))
      if (
        pullMechanism === undefined ||
        !mechanismsEquivalent(pullMechanism, normalizeIdentityPart(mechanism))
      ) {
        continue
      }
      if (!criteriaConfirmed(pull, remainderCandidate, text)) continue
      return {
        candidateId: candidate.id,
        identity: remainderIdentity,
        status: pull.association === 'uncertain' ? 'uncertain' : 'covered',
        action: 'none',
        coverage: pull.association === 'uncertain' ? 'none' : 'full',
        reason: `uncovered remainder is already covered by pull request #${String(pull.number)}`,
        references: [`pr:#${String(pull.number)}`],
        ...relatedFields,
      }
    }
    for (const change of existing.activeChanges ?? []) {
      if (
        change.coverage === 'full' &&
        change.association !== 'uncertain' &&
        (change.type === undefined || change.type === remainderCandidate.type) &&
        change.component !== undefined &&
        normalizeIdentityPart(change.component) === component &&
        change.mechanism !== undefined &&
        normalizedPart !== '' &&
        mechanismsEquivalent(
          normalizeIdentityPart(change.mechanism),
          normalizeIdentityPart(mechanism),
        ) &&
        criteriaConfirmed(change, remainderCandidate, undefined)
      ) {
        return {
          candidateId: candidate.id,
          identity: remainderIdentity,
          status: 'covered',
          action: 'none',
          coverage: 'full',
          reason: `uncovered remainder is already covered by active change ${change.name}`,
          references: [`change:${change.name}`],
          ...relatedFields,
        }
      }
    }
    for (const record of existing.privateRecords ?? []) {
      if (
        (record.coverage ?? 'full') === 'full' &&
        record.association !== 'uncertain' &&
        (record.type === undefined || record.type === remainderCandidate.type) &&
        normalizeIdentityPart(record.component) === component &&
        mechanismsEquivalent(
          normalizeIdentityPart(record.mechanism),
          normalizeIdentityPart(mechanism),
        ) &&
        criteriaConfirmed(record, remainderCandidate, undefined)
      ) {
        return {
          candidateId: candidate.id,
          identity: remainderIdentity,
          status: 'covered',
          action: 'none',
          coverage: 'full',
          reason: `uncovered remainder is already covered by private record ${record.id}`,
          references: [`private:${record.id}`],
          ...relatedFields,
        }
      }
    }
    return undefined
  }
  for (const change of matchedChanges) {
    if (change.association === 'uncertain') {
      return {
        candidateId: candidate.id,
        identity,
        status: 'uncertain',
        action: 'none',
        coverage: 'none',
        reason: `association with active change ${change.name} is uncertain; keep it private`,
        references: [`change:${change.name}`],
        ...relatedFields,
      }
    }
    if (change.coverage === 'full') {
      return {
        candidateId: candidate.id,
        identity,
        status: 'covered',
        action: 'none',
        coverage: 'full',
        reason: `fully covered by active change ${change.name} without an eligible canonical issue; suppress the duplicate`,
        references: [`change:${change.name}`],
        ...relatedFields,
      }
    }
    const remainder = change.remainder
    if (remainder !== undefined && remainderSuitable(remainder, candidate)) {
      const alreadyCovered = remainderCovered(remainder.mechanism, remainder.acceptance)
      if (alreadyCovered !== undefined) return alreadyCovered
      const remainderIdentity = canonicalFindingIdentity({
        type: candidate.type,
        component: candidate.component,
        ...(candidate.type === 'optimization'
          ? { mechanism: remainder.mechanism }
          : { missingMeasurement: remainder.mechanism }),
      })
      return {
        candidateId: candidate.id,
        identity: remainderIdentity,
        status: 'uncovered-remainder',
        action: 'create',
        coverage: 'partial',
        reason: `active change ${change.name} covers part of the mechanism; publish the independently proven uncovered remainder`,
        references: [`change:${change.name}`],
        ...relatedFields,
        uncoveredRemainder: {
          mechanism: remainder.mechanism,
          acceptance: remainder.acceptance,
          ...(remainder.exposureMs === undefined ? {} : { exposureMs: remainder.exposureMs }),
          ...(remainder.knownDurationsMs === undefined
            ? {}
            : { knownDurationsMs: remainder.knownDurationsMs }),
          ...(remainder.blockedDecision === undefined
            ? {}
            : { blockedDecision: remainder.blockedDecision }),
          ...(remainder.checkedSources === undefined
            ? {}
            : { checkedSources: remainder.checkedSources }),
        },
      }
    }
    return {
      candidateId: candidate.id,
      identity,
      status: 'covered',
      action: 'none',
      coverage: 'partial',
      reason: `active change ${change.name} has partial coverage and no proven uncovered remainder; keep it private`,
      references: [`change:${change.name}`],
      ...relatedFields,
    }
  }
  for (const pull of existing.pullRequests ?? []) {
    const text = `${pull.title}\n${pull.body ?? ''}`
    const parsed = parseCanonicalTitle(pull.title)
    const textType =
      candidate.type === 'optimization'
        ? /optimi[sz]/iu.test(text)
          ? 'optimization'
          : undefined
        : /measur/iu.test(text)
          ? 'measurement-gap'
          : undefined
    const type = parsed?.type ?? pull.type ?? textType
    if (type !== candidate.type) continue
    const pullComponent =
      parsed?.component ??
      (pull.component === undefined
        ? mentions(text, candidate.component)
          ? component
          : undefined
        : normalizeIdentityPart(pull.component))
    if (pullComponent !== component) continue
    const pullMechanism =
      parsed?.mechanism ??
      (pull.mechanism === undefined
        ? mentions(text, part)
          ? normalizedPart
          : undefined
        : normalizeIdentityPart(pull.mechanism))
    if (pullMechanism === undefined || !mechanismsEquivalent(pullMechanism, normalizedPart)) {
      continue
    }
    if (!criteriaConfirmed(pull, candidate, text)) continue
    if (pull.association === 'uncertain') {
      return {
        candidateId: candidate.id,
        identity,
        status: 'uncertain',
        action: 'none',
        coverage: 'none',
        reason: `association with pull request #${String(pull.number)} is uncertain; keep it private`,
        references: [`pr:#${String(pull.number)}`],
        ...relatedFields,
      }
    }
    return {
      candidateId: candidate.id,
      identity,
      status: 'covered',
      action: 'none',
      coverage: 'full',
      reason: `covered by pull request #${String(pull.number)} without an eligible canonical issue; suppress the duplicate`,
      references: [`pr:#${String(pull.number)}`],
      ...relatedFields,
    }
  }
  for (const record of existing.privateRecords ?? []) {
    if (
      (record.type === undefined || record.type === candidate.type) &&
      normalizeIdentityPart(record.component) === component &&
      normalizeIdentityPart(record.mechanism) === normalizedPart &&
      criteriaConfirmed(record, candidate, undefined)
    ) {
      if (record.association === 'uncertain') {
        return {
          candidateId: candidate.id,
          identity,
          status: 'uncertain',
          action: 'none',
          coverage: 'none',
          reason: `association with private record ${record.id} is uncertain; keep it private`,
          references: [`private:${record.id}`],
          ...relatedFields,
        }
      }
      if ((record.coverage ?? 'full') === 'full') {
        return {
          candidateId: candidate.id,
          identity,
          status: 'covered',
          action: 'none',
          ...(record.issue === undefined ? {} : { canonicalIssue: record.issue }),
          coverage: 'full',
          reason: `already associated with private record ${record.id}; suppress the duplicate`,
          references: [`private:${record.id}`],
          ...relatedFields,
        }
      }
      if (record.remainder !== undefined && remainderSuitable(record.remainder, candidate)) {
        const alreadyCovered = remainderCovered(
          record.remainder.mechanism,
          record.remainder.acceptance,
        )
        if (alreadyCovered !== undefined) return alreadyCovered
        const remainderIdentity = canonicalFindingIdentity({
          type: candidate.type,
          component: candidate.component,
          ...(candidate.type === 'optimization'
            ? { mechanism: record.remainder.mechanism }
            : { missingMeasurement: record.remainder.mechanism }),
        })
        return {
          candidateId: candidate.id,
          identity: remainderIdentity,
          status: 'uncovered-remainder',
          action: 'create',
          coverage: 'partial',
          reason: `private record ${record.id} covers part of the mechanism; publish the independently proven uncovered remainder`,
          references: [`private:${record.id}`],
          ...relatedFields,
          uncoveredRemainder: {
            mechanism: record.remainder.mechanism,
            acceptance: record.remainder.acceptance,
            ...(record.remainder.exposureMs === undefined
              ? {}
              : { exposureMs: record.remainder.exposureMs }),
            ...(record.remainder.knownDurationsMs === undefined
              ? {}
              : { knownDurationsMs: record.remainder.knownDurationsMs }),
            ...(record.remainder.blockedDecision === undefined
              ? {}
              : { blockedDecision: record.remainder.blockedDecision }),
            ...(record.remainder.checkedSources === undefined
              ? {}
              : { checkedSources: record.remainder.checkedSources }),
          },
        }
      }
      return {
        candidateId: candidate.id,
        identity,
        status: 'covered',
        action: 'none',
        coverage: 'partial',
        reason: `private record ${record.id} has partial coverage and no proven uncovered remainder; keep it private`,
        references: [`private:${record.id}`],
        ...relatedFields,
      }
    }
  }
  return {
    candidateId: candidate.id,
    identity,
    status: 'eligible',
    action: 'create',
    coverage: 'none',
    reason: 'no existing work covers this finding',
    references: [],
    ...relatedFields,
  }
}

export interface PublicationSelection {
  readonly outcome: 'optimization' | 'measurement-gap' | 'quiet'
  readonly type?: FindingType
  readonly candidateId?: string
  readonly title?: string
  readonly fingerprint?: string
  readonly identity?: string
  readonly action?: 'create' | 'comment' | 'reopen'
  readonly canonicalIssue?: number
  readonly relatedMeasurementIssue?: number
  readonly rank?: number
  readonly totalRanked?: number
  readonly gapRank?: number
  readonly reason: string
  readonly references: readonly string[]
  readonly candidate?: Candidate
  readonly gap?: RankedMeasurementGap
  readonly missingMeasurement?: string
  readonly mechanism?: string
  readonly acceptance?: readonly string[]
  readonly exposureMs?: number
}

function publicAction(result: ReconciliationResult): boolean {
  return (
    (result.status === 'eligible' || result.status === 'uncovered-remainder') &&
    result.action !== 'none'
  )
}

/**
 * Select the highest-ranked eligible verified optimization, otherwise the
 * highest-exposure qualifying measurement gap, otherwise quiet. Actual ranks
 * are preserved when an earlier candidate has no eligible public action.
 */
export function selectPerformanceFinding(input: {
  readonly ranking: Ranking
  readonly entries: readonly CandidateEntry[]
  readonly reconciliations: readonly ReconciliationResult[]
}): PublicationSelection {
  const reconciliationById = new Map(
    input.reconciliations.map((result) => [result.candidateId, result] as const),
  )
  const fallback = (candidate: Candidate): ReconciliationResult => {
    const part = findingPart(candidate)
    return {
      candidateId: candidate.id,
      identity: canonicalFindingIdentity({
        type: candidate.type,
        component: candidate.component,
        ...(candidate.type === 'optimization'
          ? { mechanism: candidate.mechanism }
          : { missingMeasurement: part }),
      }),
      status: 'eligible',
      action: 'create',
      coverage: 'none',
      reason: 'no existing work covers this finding',
      references: [],
    }
  }
  const entryById = new Map(input.entries.map((entry) => [entry.candidate.id, entry] as const))
  const order =
    input.ranking.fullOrder !== undefined && input.ranking.fullOrder.length > 0
      ? input.ranking.fullOrder
      : input.ranking.order
  for (let index = 0; index < order.length; index += 1) {
    const entry = order[index]
    if (entry === undefined) continue
    const candidate = entry.candidate
    if (candidate.type !== 'optimization') continue
    if (entry.level !== 'verified' || entry.gate.length > 0) continue
    const reconciled = reconciliationById.get(candidate.id) ?? fallback(candidate)
    if (!publicAction(reconciled)) continue
    const mechanism = reconciled.uncoveredRemainder?.mechanism ?? candidate.mechanism
    const acceptance = reconciled.uncoveredRemainder?.acceptance ?? candidate.acceptance
    const title =
      reconciled.uncoveredRemainder === undefined && reconciled.canonicalTitle !== undefined
        ? reconciled.canonicalTitle
        : canonicalTitleFor({
            type: 'optimization',
            component: candidate.component,
            mechanism,
          })
    const fingerprint =
      reconciled.uncoveredRemainder === undefined && reconciled.canonicalFingerprint !== undefined
        ? reconciled.canonicalFingerprint
        : performanceFingerprint(title)
    return {
      outcome: 'optimization',
      type: 'optimization',
      candidateId: candidate.id,
      title,
      fingerprint,
      identity: reconciled.identity,
      action: reconciled.action === 'none' ? 'create' : reconciled.action,
      ...(reconciled.canonicalIssue === undefined
        ? {}
        : { canonicalIssue: reconciled.canonicalIssue }),
      ...(reconciled.relatedMeasurementIssue === undefined
        ? {}
        : { relatedMeasurementIssue: reconciled.relatedMeasurementIssue }),
      rank: index + 1,
      totalRanked: order.length,
      reason: reconciled.reason,
      references: reconciled.references,
      mechanism,
      ...(acceptance === undefined ? {} : { acceptance }),
      candidate,
    }
  }
  const gapCandidates = input.entries
    .filter((entry) => entry.candidate.type === 'measurement-gap')
    .map((entry) => {
      const candidate = entry.candidate
      const reconciled = reconciliationById.get(candidate.id) ?? fallback(candidate)
      const remainder = reconciled.uncoveredRemainder
      if (
        remainder === undefined ||
        candidate.gap === undefined ||
        candidate.type !== 'measurement-gap'
      ) {
        return candidate
      }
      const exposureMs = remainder.exposureMs ?? 0
      return {
        ...candidate,
        mechanism: remainder.mechanism,
        gap: {
          ...candidate.gap,
          missingMeasurement: remainder.mechanism,
          acceptance: remainder.acceptance,
          exposureMs,
          knownDurationsMs: remainder.knownDurationsMs ?? exposureMs,
          ...(remainder.blockedDecision === undefined
            ? {}
            : { blockedDecision: remainder.blockedDecision }),
          ...(remainder.checkedSources === undefined
            ? {}
            : { checkedSources: remainder.checkedSources }),
        },
      }
    })
  const rankedGaps = rankMeasurementGaps(
    gapCandidates.flatMap((candidate) => (candidate.gap === undefined ? [] : [candidate.gap])),
  )
  const candidateByGap = new Map(
    gapCandidates.flatMap((candidate) =>
      candidate.gap === undefined ? [] : [[candidate.gap.id, candidate] as const],
    ),
  )
  for (let index = 0; index < rankedGaps.length; index += 1) {
    const gap = rankedGaps[index]
    if (gap === undefined) continue
    const candidate = candidateByGap.get(gap.id)
    if (candidate === undefined || candidate.gap === undefined) continue
    if (entryById.get(candidate.id)?.level === 'verified') continue
    const reconciled = reconciliationById.get(candidate.id) ?? fallback(candidate)
    if (!publicAction(reconciled)) continue
    const missing = reconciled.uncoveredRemainder?.mechanism ?? candidate.gap.missingMeasurement
    const acceptance = reconciled.uncoveredRemainder?.acceptance ?? candidate.gap.acceptance
    const adjustedGap: RankedMeasurementGap = {
      ...gap,
      missingMeasurement: missing,
      acceptance,
      ...(candidate.gap.exposureMs === undefined ? {} : { exposureMs: candidate.gap.exposureMs }),
      ...(candidate.gap.knownDurationsMs === undefined
        ? {}
        : { knownDurationsMs: candidate.gap.knownDurationsMs }),
    }
    const title =
      reconciled.uncoveredRemainder === undefined && reconciled.canonicalTitle !== undefined
        ? reconciled.canonicalTitle
        : canonicalTitleFor({
            type: 'measurement-gap',
            component: candidate.component,
            missingMeasurement: missing,
          })
    const fingerprint =
      reconciled.uncoveredRemainder === undefined && reconciled.canonicalFingerprint !== undefined
        ? reconciled.canonicalFingerprint
        : performanceFingerprint(title)
    return {
      outcome: 'measurement-gap',
      type: 'measurement-gap',
      candidateId: candidate.id,
      title,
      fingerprint,
      identity: reconciled.identity,
      action: reconciled.action === 'none' ? 'create' : reconciled.action,
      ...(reconciled.canonicalIssue === undefined
        ? {}
        : { canonicalIssue: reconciled.canonicalIssue }),
      rank: index + 1,
      gapRank: index + 1,
      totalRanked: rankedGaps.length,
      reason: reconciled.reason,
      references: reconciled.references,
      candidate,
      gap: adjustedGap,
      missingMeasurement: missing,
      mechanism: reconciled.uncoveredRemainder?.mechanism ?? candidate.mechanism,
      acceptance,
      ...(adjustedGap.exposureMs === undefined ? {} : { exposureMs: adjustedGap.exposureMs }),
    }
  }
  return {
    outcome: 'quiet',
    reason:
      'no eligible verified optimization or qualifying measurement gap exists for this window',
    references: [],
  }
}

function display(value: string | number | undefined | null): string {
  if (value === undefined || value === null) return 'unknown'
  const text = String(value)
  return text.trim() === '' ? 'unknown' : text
}

function formatRange(range: SupportedRange | undefined): string {
  if (range === undefined) return 'unknown'
  return `${String(range.lowerMs / 60_000)}-${String(range.upperMs / 60_000)} min/day`
}

function bullets(values: readonly string[], fallback = '- unknown'): string {
  const present = values.filter((value) => value.trim() !== '')
  return present.length === 0 ? fallback : present.map((value) => `- ${value}`).join('\n')
}

export interface PerformanceFindingBodyInput {
  readonly type: FindingType
  readonly impact: {
    readonly ownerConfirmed?: SupportedRange
    readonly ownerEstimated?: SupportedRange
    readonly engineeringMsPerDay?: number
    readonly resources?: readonly { readonly unit: string; readonly saving: string | number }[]
    readonly rank?: number
    readonly totalRanked?: number
    readonly quality?: string
    readonly causeConfidence?: string
  }
  readonly selection: {
    readonly rationale: string
    readonly candidates: readonly {
      readonly label: string
      readonly summary: string
      readonly impact: string
    }[]
  }
  readonly evidence: {
    readonly window: { readonly from: string; readonly to: string; readonly label: string }
    readonly mode: string
    readonly occurrences?: number
    readonly independentSamples?: number
    readonly coverage?: string
    readonly baseline?: string
    readonly baselineSource?: string
    readonly formula?: string
    readonly substitution?: string
    readonly observedExposure?: string
    readonly limitations?: readonly string[]
  }
  readonly cause: string
  readonly direction: string
  readonly acceptance: readonly string[]
  readonly guardrails: readonly string[]
  readonly related?: {
    readonly issues?: readonly number[]
    readonly activeChanges?: readonly string[]
    readonly measurementIssue?: number
  }
}

/** Format the ordered eight-section public body contract for either finding type. */
export function formatPerformanceBody(input: PerformanceFindingBodyInput): string {
  const resources =
    input.impact.resources === undefined || input.impact.resources.length === 0
      ? 'unknown'
      : input.impact.resources
          .map((resource) => `${resource.unit}: ${display(resource.saving)}`)
          .join(', ')
  const rank =
    input.impact.rank === undefined
      ? 'unknown'
      : `${String(input.impact.rank)}${input.impact.totalRanked === undefined ? '' : ` of ${String(input.impact.totalRanked)}`}`
  const comparison =
    input.selection.candidates.length === 0
      ? '- unknown'
      : [
          '| Candidate | Finding | Supported impact |',
          '| --- | --- | --- |',
          ...input.selection.candidates.map(
            (candidate) =>
              `| ${display(candidate.label)} | ${display(candidate.summary)} | ${display(candidate.impact)} |`,
          ),
        ].join('\n')
  const relatedIssues = [...(input.related?.issues ?? [])]
  if (input.related?.measurementIssue !== undefined) {
    relatedIssues.push(input.related.measurementIssue)
  }
  const relatedLines = [
    ...(relatedIssues.length === 0
      ? []
      : [
          `- Issues: ${[...new Set(relatedIssues)].map((issue) => `#${String(issue)}`).join(', ')}`,
        ]),
    ...(input.related?.activeChanges?.length
      ? [`- Active changes: ${input.related.activeChanges.join(', ')}`]
      : []),
  ]
  const causeHeading =
    input.type === 'optimization'
      ? '## 4. Root cause and reproduction'
      : '## 4. Observed costly scenario and attribution gap'
  const directionHeading =
    input.type === 'optimization' ? '## 5. Optimization direction' : '## 5. Required measurement'
  const evidenceLines = [
    `- Window: ${display(input.evidence.window.label)} [${display(input.evidence.window.from)}, ${display(input.evidence.window.to)})`,
    `- Selection mode: ${display(input.evidence.mode)}`,
    `- Occurrences: ${display(input.evidence.occurrences)}`,
    `- Independent samples: ${display(input.evidence.independentSamples)}`,
    `- Coverage: ${display(input.evidence.coverage)}`,
    `- Baseline: ${display(input.evidence.baseline)}`,
    `- Baseline source: ${display(input.evidence.baselineSource)}`,
    `- Formula: ${display(input.evidence.formula)}`,
    `- Substitution: ${display(input.evidence.substitution)}`,
    ...(input.type === 'measurement-gap'
      ? [`- Observed exposure: ${display(input.evidence.observedExposure)}`]
      : []),
    ...(input.evidence.limitations ?? []).map((line) => `- Limitation: ${line}`),
  ]
  return [
    '## 1. Expected daily impact',
    '',
    '| Impact | Value |',
    '| --- | --- |',
    `| Confirmed owner time | ${formatRange(input.impact.ownerConfirmed)} |`,
    `| Estimated owner time | ${formatRange(input.impact.ownerEstimated)} |`,
    `| Engineering task-minutes | ${display(input.impact.engineeringMsPerDay === undefined ? undefined : input.impact.engineeringMsPerDay / 60_000)} |`,
    `| Measured resources | ${resources} |`,
    `| Rank | ${rank} |`,
    `| Evidence quality Q | ${display(input.impact.quality)} |`,
    `| Cause confidence A | ${display(input.impact.causeConfidence)} |`,
    '',
    '## 2. Selection rationale',
    '',
    display(input.selection.rationale),
    '',
    comparison,
    '',
    '## 3. Measurement evidence',
    '',
    ...evidenceLines,
    '',
    causeHeading,
    '',
    display(input.cause),
    '',
    directionHeading,
    '',
    display(input.direction),
    '',
    '## 6. Acceptance criteria',
    '',
    bullets(input.acceptance),
    '',
    '## 7. Correctness, verification, privacy, and resource guardrails',
    '',
    bullets(input.guardrails),
    '',
    '## 8. Related issues and active changes',
    '',
    bullets(relatedLines, '- None recorded'),
    '',
  ].join('\n')
}

export interface RecurrenceCommentInput {
  readonly type: FindingType
  readonly metrics: readonly {
    readonly label: string
    readonly previous?: string | number
    readonly current?: string | number
    readonly delta?: string | number
  }[]
  readonly affectedTasks: {
    readonly previous?: number
    readonly current?: number
    readonly delta?: number
  }
  readonly note?: string
}

/** Format a recurrence comment preserving the public section order with deltas. */
export function formatRecurrenceComment(input: RecurrenceCommentInput): string {
  const rows =
    input.metrics.length === 0
      ? [
          '| Metric | Previous | Current | Delta |',
          '| --- | --- | --- | --- |',
          '| unknown | unknown | unknown | unknown |',
        ]
      : [
          '| Metric | Previous | Current | Delta |',
          '| --- | --- | --- | --- |',
          ...input.metrics.map(
            (row) =>
              `| ${display(row.label)} | ${display(row.previous)} | ${display(row.current)} | ${display(row.delta)} |`,
          ),
        ]
  const affected = `Previous: ${display(input.affectedTasks.previous)}, current: ${display(input.affectedTasks.current)}, change: ${display(input.affectedTasks.delta)}`
  const direction =
    input.type === 'optimization' ? '## 5. Optimization direction' : '## 5. Required measurement'
  return [
    '## 1. Expected daily impact',
    '',
    ...rows,
    '',
    '## 2. Selection rationale',
    '',
    display(input.note ?? 'The same canonical finding recurred with fresh evidence.'),
    '',
    '## 3. Measurement evidence',
    '',
    `- Affected tasks: ${affected}`,
    '',
    '## 4. Root cause or attribution gap',
    '',
    'Unchanged from the canonical issue; the recurrence comment adds fresh observations only.',
    '',
    direction,
    '',
    'See the canonical issue for the recorded direction and criteria.',
    '',
    '## 6. Acceptance criteria',
    '',
    'Keep the recorded acceptance criteria on the canonical issue.',
    '',
    '## 7. Correctness, verification, privacy, and resource guardrails',
    '',
    'The existing correctness, privacy, and resource guardrails remain in force.',
    '',
    '## 8. Related issues and active changes',
    '',
    '- The canonical issue and its linked work remain unchanged.',
    '',
  ].join('\n')
}

export interface FollowUpTarget {
  readonly candidateId: string
  readonly baselineMs: number
  readonly targetMs: number
  readonly resources?: readonly ResourceImpact[]
  readonly acceptance?: readonly string[]
}

export interface FollowUpObservation {
  readonly windowFrom?: number
  readonly windowTo?: number
  readonly comparable: boolean
  readonly inactive?: boolean
  readonly observedMs?: number
  readonly samples: number
  readonly resources?: readonly ResourceImpact[]
}

export interface FollowUpVerification {
  readonly status: 'improved' | 'missed-target' | 'pending' | 'regressed'
  readonly improvementMs?: number
  readonly remainingLossMs?: number
  readonly reason: string
  readonly stopRecurrence: boolean
  readonly autoClose: false
  readonly ownerApproval: false
}

/**
 * Private follow-up verification against comparable observations and recorded
 * criteria. Absence of observations or an inactive window stays pending, and a
 * result never closes an issue or grants approval.
 */
const NUMBER_WORDS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
}

/** The minimum independent sample count stated by acceptance criteria, when any. */
function acceptanceMinimumSamples(acceptance: readonly string[] | undefined): number | undefined {
  let required: number | undefined
  const nouns = '(?:observations?|samples?|runs?|measurements?|trials?|forms?)'
  const numberWords = '(one|two|three|four|five|six|seven|eight|nine|ten)'
  const modifiers = `(?:(?!(?:${numberWords.slice(1, -1)})\\b)(?=[a-z0-9-]*[a-z])[a-z0-9][a-z0-9-]*\\s+){0,4}?`
  const operators =
    '(?:minimum(?:\\s+of)?\\s*:?|at\\s+least|min\\.?|>=|no\\s+fewer\\s+than|not\\s+less\\s+than)'
  const wordOperators =
    '(?:minimum(?:\\s+of)?\\s*:?|at\\s+least|min\\.?|no\\s+fewer\\s+than|not\\s+less\\s+than)'
  const numeric = new RegExp(`${operators}\\s*(\\d+)\\s+${modifiers}${nouns}\\b`, 'giu')
  const wordPattern = new RegExp(
    `${wordOperators}\\s*${numberWords}\\s+${modifiers}${nouns}\\b`,
    'giu',
  )
  const countToken = `(\\d+|${numberWords})`
  const sharedMinimum = new RegExp(
    `${operators}\\s*${countToken}\\s+${modifiers}${nouns}\\b((?:\\s*(?:,|and)\\s*(?:${operators}\\s*)?${countToken}\\s+${modifiers}${nouns}\\b)*)`,
    'giu',
  )
  const countInText = new RegExp(`(?:^|\\s)${countToken}\\s+${modifiers}${nouns}\\b`, 'giu')
  const parseCount = (token: string | undefined): number | undefined => {
    if (token === undefined) return undefined
    const numeric = /^\d+$/u.test(token) ? Number(token) : NUMBER_WORDS[token]
    return numeric !== undefined && numeric > 0 ? numeric : undefined
  }
  const reverseNumeric = new RegExp(
    `(\\d+)\\s*\\+?\\s+${modifiers}${nouns}\\s+(?:or\\s+more|minimum)\\b`,
    'giu',
  )
  const plusNumeric = new RegExp(`(\\d+)\\s*\\+\\s*${nouns}\\b`, 'giu')
  const leadingOrMoreNumeric = new RegExp(
    `(\\d+)\\s*(?:\\+|or\\s+more)\\s+${modifiers}${nouns}\\b`,
    'giu',
  )
  const trailingOperatorNumeric = new RegExp(
    `${nouns}\\s*:?\\s*(?:>=|minimum(?:\\s+of)?\\b|at\\s+least\\b|min\\.?)\\s*(\\d+)\\b`,
    'giu',
  )
  const reverseWord = new RegExp(
    `${numberWords}\\s+${modifiers}${nouns}\\s+(?:or\\s+more|minimum)\\b`,
    'giu',
  )
  const leadingOrMoreWord = new RegExp(
    `${numberWords}\\s+or\\s+more\\s+${modifiers}${nouns}\\b`,
    'giu',
  )
  const trailingOperatorWord = new RegExp(
    `${nouns}\\s*:?\\s*${wordOperators}\\s*${numberWords}\\b`,
    'giu',
  )
  for (const criterion of acceptance ?? []) {
    const text = criterion.trim().toLowerCase().replaceAll('≥', '>=').replaceAll('≤', '<=')
    for (const match of text.matchAll(sharedMinimum)) {
      for (const count of (match[0] ?? '').matchAll(countInText)) {
        const value = parseCount(count[1])
        if (value !== undefined) required = Math.max(required ?? 0, value)
      }
    }
    for (const pattern of [
      numeric,
      reverseNumeric,
      plusNumeric,
      leadingOrMoreNumeric,
      trailingOperatorNumeric,
    ]) {
      for (const match of text.matchAll(pattern)) {
        const value = Number(match[1])
        if (Number.isFinite(value) && value > 0) required = Math.max(required ?? 0, value)
      }
    }
    for (const pattern of [wordPattern, reverseWord, leadingOrMoreWord, trailingOperatorWord]) {
      for (const match of text.matchAll(pattern)) {
        const word = match[1]
        const value = word === undefined ? undefined : NUMBER_WORDS[word]
        if (value !== undefined) required = Math.max(required ?? 0, value)
      }
    }
  }
  return required
}

export function verifyFollowUp(
  target: FollowUpTarget,
  observation: FollowUpObservation,
): FollowUpVerification {
  const base = { autoClose: false as const, ownerApproval: false as const }
  if (
    observation.inactive === true ||
    !observation.comparable ||
    observation.observedMs === undefined ||
    observation.samples === 0 ||
    !Number.isFinite(observation.observedMs)
  ) {
    return {
      ...base,
      status: 'pending',
      reason: 'no comparable active observation is available yet; the issue stays unchanged',
      stopRecurrence: false,
    }
  }
  const minimumSamples = acceptanceMinimumSamples(target.acceptance)
  if (minimumSamples !== undefined && observation.samples < minimumSamples) {
    return {
      ...base,
      status: 'pending',
      reason: `acceptance criteria require at least ${String(minimumSamples)} independent samples; ${String(observation.samples)} observed`,
      stopRecurrence: false,
    }
  }
  const requiredResources = target.resources ?? []
  const missingResource = requiredResources.find(
    (baseline) =>
      observation.resources === undefined ||
      !observation.resources.some((resource) => resource.unit === baseline.unit),
  )
  if (missingResource !== undefined) {
    return {
      ...base,
      status: 'pending',
      reason: `measured resource is missing for required limit unit ${missingResource.unit}`,
      stopRecurrence: false,
    }
  }
  const observed = observation.observedMs
  const resourceRegression = requiredResources.find((baseline) => {
    const current = observation.resources?.find((resource) => resource.unit === baseline.unit)
    return current !== undefined && current.observed > baseline.optimized
  })
  if (resourceRegression !== undefined) {
    return {
      ...base,
      status: 'regressed',
      reason: `measured resource guardrail regressed for ${resourceRegression.unit}`,
      stopRecurrence: false,
    }
  }
  if (observed > target.baselineMs) {
    return {
      ...base,
      status: 'regressed',
      remainingLossMs: Math.max(0, observed - target.targetMs),
      reason: 'comparable observation is slower than the recorded pre-optimization baseline',
      stopRecurrence: false,
    }
  }
  if (observed > target.targetMs) {
    return {
      ...base,
      status: 'missed-target',
      remainingLossMs: observed - target.targetMs,
      reason:
        'comparable observation still misses the recorded target; the remaining loss stays eligible',
      stopRecurrence: false,
    }
  }
  return {
    ...base,
    status: 'improved',
    improvementMs: Math.max(0, target.baselineMs - observed),
    reason: 'comparable observation meets the recorded target without a guardrail regression',
    stopRecurrence: true,
  }
}

/** Acceptance criteria derived from a measurement gap; bounded, checkable statements. */
export function gapAcceptance(gap: {
  readonly acceptance: readonly string[]
  readonly missingMeasurement: string
}): readonly string[] {
  return gap.acceptance.length > 0
    ? gap.acceptance
    : [`Record ${gap.missingMeasurement} for the affected scenario over one comparable window`]
}

/** Baseline duration in one comparable observation; undefined when no baseline exists. */
export function baselineDurationOf(baseline: Baseline | undefined): number | undefined {
  return baseline === undefined ? undefined : baseline.durationMs
}
