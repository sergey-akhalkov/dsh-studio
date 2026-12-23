import type { Dirent } from 'node:fs'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { CHANGE_NAME } from './command-parse.js'
import {
  DEFINITION_ID,
  type Definition,
  type RecordEvidence,
  resolveOwnership,
  reviewIdentityOf,
  reviewStoreOf,
  type Step,
} from './definitions.js'
import {
  cleanTransitionWorktreeCurrent,
  currentSpecDigest,
  MAX_REVIEW_RECORD_BYTES,
  readWorkspaceFile,
  resolveEvidenceText,
  reviewDigest,
  reviewedRevisionError,
  scopedCurrentWorktreeDigest,
  specDigest,
  workspaceFilePresence,
} from './evidence.js'
import { isInside } from './fs-change.js'
import { defaultGit, type GitRunner } from './git.js'
import type { IntegrationReadiness } from './integration-readiness.js'
import { SESSION_ID } from './involvement.js'
import type { MergeConflictIdentity, MergeStateStatus } from './merge-authorization.js'
import { conflictObligationStatus, verifyIntegrationCoverage } from './merge-authorization.js'
import {
  checkedTaskLines,
  portableTaskReview,
  type ReviewApprovalBinding,
  reviewerBinding,
  type TaskLine,
} from './parity.js'
import { localRecordError } from './projection.js'
import {
  concentratedFindingClasses,
  currentReviewUnitDigests,
  localReviewRecordPath,
  reviewPhase,
  type SectionReview,
  sanitizeReviewText,
  workspacePattern,
} from './review.js'
import { isCyberPolicyRecord } from './review-policy.js'
import {
  reviewInputTree,
  type SnapshotFallbackCategory,
  snapshotFallbackCategoryOf,
} from './review-snapshot.js'
import {
  type ReviewDurationsView,
  RUN_ID,
  type RunStep,
  reviewDurationsView,
  sameWorkspace,
  type WorkflowRun,
} from './runs.js'
import {
  numberedTasks,
  resolveTaskSection,
  sectionRecordId,
  type TaskSection,
  taskOf,
} from './tasks.js'
import type { ReviewLiveness } from './tools.js'

/**
 * The review read model the change card and the session rows render: the static
 * whole-spec verdict at its digest with the portable task-review coverage the
 * archive gate counts, and the live projection of the reviews the scheduler is
 * running. One definition of "reviewed" — the gate's — so the card can never
 * disagree with an archive decision; liveness stays the executor's #7 rule and
 * is never re-derived here.
 */

export interface ChangeReviewSummary {
  /** The last local whole-spec record, or null when no local record exists. */
  readonly spec: {
    readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR'
    /** The record digest equals the current change-artifact digest. */
    readonly current: boolean
    /** The reviewed digest recorded by the record itself. */
    readonly digest?: string
    /** The signed run identity recorded by the record, when it carries one. */
    readonly runId?: string
    /** ISO timestamp of the record. */
    readonly at: string
    readonly findings: number
    readonly reviewer: string
    readonly model?: string
  } | null
  /**
   * The last local integration record while the archive gate's obligation
   * exists, null when that record is missing. Absent when the obligation does
   * not exist: the plan is incomplete, or the definition is absent or unowned.
   */
  readonly integration?: {
    readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR'
    /** The record binds the current scoped or full reviewed-input tree digest. */
    readonly current: boolean
    /** The reviewed digest recorded by the record itself. */
    readonly digest?: string
    /** The signed run identity recorded by the record, when it carries one. */
    readonly runId?: string
    /** ISO timestamp of the record. */
    readonly at: string
    readonly findings: number
    readonly reviewer: string
    readonly model?: string
  } | null
  /** Checked-task coverage, or null when tasks.md is missing/unreadable. */
  readonly tasks: {
    readonly checked: number
    readonly passed: number
    /** The missing checked tasks' numbers, bounded to 20 entries. */
    readonly missing: readonly string[]
    /** Newest matching approval time, when there is at least one. */
    readonly at?: string
  } | null
}

/** One live or waiting review the card and the session rows render. */
export interface ReviewLiveEntry {
  readonly session: string
  /** The durable run id: one review instance, stable across polls. */
  readonly runId: string
  readonly change: string
  readonly definition: string
  /** The record store the review publishes to; a gated producer writes it. */
  readonly store?: string
  /** `spec` for a whole spec phase, `tasks` for task scope, `integration` for integration. */
  readonly unit: 'spec' | 'tasks' | 'integration'
  /** Stable unit identity (`task:<id>` or `section:<key>`); labels are display only. */
  readonly unitKey?: string
  /** Bounded unit detail: a section title, a task number, or a phase. */
  readonly label?: string
  readonly state: 'starting' | 'live' | 'waiting'
  readonly attempt: number
  /** ISO timestamp of when the current attempt started (or began waiting). */
  readonly since: string
  /** The checked task ids this review covers, when the run records them. */
  readonly covered?: readonly string[]
  /** The reviewed-inputs digest the run bound, when it recorded one. */
  readonly digest?: string
  /** The scoped digest of the change's owned surface, for whole-scope coverage. */
  readonly scopeDigest?: string
  /** The conflict resolution identity this run covers on an integration round. */
  readonly conflictAt?: MergeConflictIdentity
  /** The engine's failure class on an ERROR settlement. */
  readonly failureClass?: string
  /** The installed definition's display name, when the workspace has it. */
  readonly title?: string
  /** The bounded, path-redacted assignment preview of the running attempt. */
  readonly prompt?: string
  /** The selected input mode recorded on the authenticated review step. */
  readonly reviewMode?: 'snapshot' | 'live'
  /** The fixed fallback category recorded with a live review. */
  readonly fallbackReason?: SnapshotFallbackCategory
  /** Measured or unknown review-cycle intervals; absent without diagnostics. */
  readonly durations?: ReviewDurationsView
  /** Report-only age of the projected attempt at the host read, in milliseconds. */
  readonly ageMs?: number
  /** Report-only expiry: this projection has no active executor or admission. */
  readonly expired?: boolean
  /** Bounded reason for an expired projection. */
  readonly expiryReason?: string
}

/** One repeated finding class and its count on a settled record. */
export interface ReviewFindingClassCount {
  readonly class: string
  readonly count: number
}

/** One settled review the header panel keeps until the owner clears it. */
export interface ReviewSettledEntry extends Omit<ReviewLiveEntry, 'state' | 'prompt'> {
  readonly state: 'settled'
  /** A validated canonical CYBER_POLICY refusal record (never arbitrary text). */
  readonly policyRefusal?: true
  /** The installed definition's display name; the definition id when unknown. */
  readonly title: string
  /** The record store the settlement was published to; a gated producer writes it. */
  readonly store?: string
  readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR'
  /** The verdict record's finding count. */
  readonly findings: number
  /** The bounded repeated finding classes, highest count first. */
  readonly classes: readonly ReviewFindingClassCount[]
  /**
   * Severity and title of earlier FINDINGS for the same change and unit, newest
   * first, bounded. Never carries evidence text, a prompt, or a workspace path.
   */
  readonly history?: readonly ReviewHistoryFinding[]
  /** ISO timestamp of the settlement. */
  readonly settledAt: string
}

/** One earlier finding kept for the panel's history list; no evidence text. */
export interface ReviewHistoryFinding {
  readonly severity: 'P0' | 'P1'
  readonly title: string
}

/**
 * One due review unit with no run: no run id and no verdict, so the panel can
 * never mistake it for a live or settled review. `command` is the exact
 * explicit start the owner runs; the feed only reports the obligation.
 */
export interface ReviewDueEntry {
  readonly session: string
  readonly change: string
  readonly definition: string
  readonly unit: 'spec' | 'tasks' | 'integration'
  /** Stable unit identity (`task:<id>` or `section:<key>`); labels are display only. */
  readonly unitKey?: string
  /** Bounded unit detail: a section title, a task number, or a phase. */
  readonly label?: string
  /** The installed definition's display name, when the workspace has it. */
  readonly title?: string
  /** The exact explicit start, e.g. `workflows(action: "start", ...)`. */
  readonly command: string
  /** Every session that observed this obligation; `session` stays the first. */
  readonly sessions?: readonly string[]
  /** The checked task ids this obligation covers; the identity for a task unit. */
  readonly covered?: readonly string[]
  /** The reviewed-inputs digest the obligation is due at; the identity for whole scope. */
  readonly digest?: string
  /** The outstanding conflict obligation an integration row requires coverage of. */
  readonly conflictAt?: MergeConflictIdentity
  /**
   * ISO time this due observation was made. A retained settlement older than
   * this observation is history: the current worktree may have invalidated it.
   */
  readonly since?: string
}

/**
 * The review-liveness route's arrays: open reviews, retained settlements, and
 * the due units no run has picked up.
 */
export interface ReviewFeed {
  readonly live: readonly ReviewLiveEntry[]
  readonly settled: readonly ReviewSettledEntry[]
  /** Absent when the host has no due unit to report. */
  readonly due?: readonly ReviewDueEntry[]
}

/**
 * The explicit start one due unit names, in the close gate's `reviewUnitText`
 * action format so the panel and the refusal steer agree. `selector` is a
 * section or task selector; a whole-scope unit carries none.
 */
export function reviewStartCommand(change: string, definition: string, selector?: string): string {
  const target = `definitionId: "${definition}", change: "${change}"`
  return `workflows(action: "start", ${target}${selector === undefined ? '' : `, ${selector}`})`
}

/** One due unit's stable identity; labels only separate untagged units. */
export function dueReviewKey(
  entry: Pick<ReviewDueEntry, 'change' | 'definition' | 'unit' | 'unitKey' | 'label'>,
): string {
  return [entry.change, entry.definition, entry.unit, entry.unitKey ?? entry.label ?? ''].join(
    '\u0000',
  )
}

/** The obligation identity behind one due row: what the row is due *for*. */
function obligationIdentity(
  entry: Pick<ReviewDueEntry, 'covered' | 'digest' | 'conflictAt'>,
): string {
  const conflict = entry.conflictAt
  return `${[...(entry.covered ?? [])].sort().join(',')}\u0000${entry.digest ?? ''}\u0000${
    conflict === undefined ? '' : `${conflict.baseHead}:${conflict.branchHead}`
  }`
}

/** Replace one unit's due row: the last evaluation wins, the obligation stamp stays. */
export function retainDueReview(
  previous: readonly ReviewDueEntry[],
  entry: ReviewDueEntry,
): ReviewDueEntry[] {
  const key = dueReviewKey(entry)
  const prior = previous.find((row) => dueReviewKey(row) === key)
  if (prior === undefined) {
    return [{ ...entry, sessions: entry.sessions ?? [entry.session] }, ...previous]
  }
  // A continuously due unit keeps its first observation and every session that
  // observed it, so a dismissal and a second session's row survive an unchanged
  // close; a changed obligation identity is observed anew.
  const same = obligationIdentity(prior) === obligationIdentity(entry)
  const kept: ReviewDueEntry = {
    ...entry,
    ...(same && prior.since !== undefined ? { since: prior.since } : {}),
    // A replacement is the observing session's alone: earlier observers never
    // saw it, and the list route is session-attributed.
    sessions: same
      ? [
          ...new Set([
            ...(prior.sessions ?? [prior.session]),
            ...(entry.sessions ?? [entry.session]),
          ]),
        ]
      : [...new Set(entry.sessions ?? [entry.session])],
  }
  return [kept, ...previous.filter((row) => dueReviewKey(row) !== key)]
}

/**
 * Replace one change's rows of one definition and unit kind with a completed
 * evaluation's rows: a unit the evaluation no longer reports is dropped, and a
 * row it still reports keeps its observation and sessions.
 */
export function reconcileDueReviews(
  previous: readonly ReviewDueEntry[],
  change: string,
  definition: string,
  unit: ReviewDueEntry['unit'],
  rows: readonly ReviewDueEntry[],
  now = '',
): ReviewDueEntry[] {
  const inScope = (row: ReviewDueEntry): boolean =>
    row.change === change && row.definition === definition && row.unit === unit
  const stale = new Set(previous.filter(inScope).map((row) => dueReviewKey(row)))
  let next = previous
  for (const row of rows) {
    // A re-created obligation is observed now; a continuing one keeps its first
    // observation (and the owner's dismissal) through `retainDueReview`.
    const observed = row.since === undefined && now !== '' ? { ...row, since: now } : row
    next = retainDueReview(next, observed)
    stale.delete(dueReviewKey(observed))
  }
  return next.filter((row) => !(inScope(row) && stale.has(dueReviewKey(row))))
}

/** Drop one change's due rows of one unit kind before that kind is re-evaluated. */
export function forgetDueReviews(
  previous: readonly ReviewDueEntry[],
  change: string,
  unit: ReviewDueEntry['unit'],
): ReviewDueEntry[] {
  return previous.filter((entry) => entry.change !== change || entry.unit !== unit)
}

/**
 * Whether one live review covers one due row: the same unit, and for a task unit
 * every due checked task inside its coverage. A live review of the earlier tasks
 * never hides a section that grew.
 */
export function liveReviewCovers(entry: ReviewLiveEntry, row: ReviewDueEntry): boolean {
  if (entry.expired === true) return false
  if (entry.change !== row.change) return false
  // A due row names the definition its start command runs, which is the record
  // store for a gated producer (change-intake writes spec-review): either matches.
  if (entry.definition !== row.definition && entry.store !== row.definition) return false
  if (entry.unit !== row.unit) return false
  if (row.unit === 'integration' && row.conflictAt !== undefined) {
    const conflict = entry.conflictAt
    if (
      conflict === undefined ||
      conflict.baseHead !== row.conflictAt.baseHead ||
      conflict.branchHead !== row.conflictAt.branchHead
    ) {
      return false
    }
  }
  // A whole-scope row is covered only by a review of the same reviewed inputs;
  // a missing digest is not identity. A scoped worktree review carries its
  // binding in `scopeDigest`, the identity its gate compares.
  if (row.unit !== 'tasks') {
    return (
      row.digest !== undefined && (entry.digest === row.digest || entry.scopeDigest === row.digest)
    )
  }
  // A section row is covered only at its current checked set: a run of A and B
  // no longer covers the section after B is unchecked. An individual task row
  // stays covered by any live coverage that contains it.
  const covered = row.covered ?? []
  if (covered.length === 0 || entry.covered === undefined) return false
  const live = new Set(entry.covered)
  const due = new Set(covered)
  if (row.unitKey?.startsWith('section:') === true) {
    // Distinct ids on both sides: repeated task text cannot inflate the count.
    return live.size === due.size && [...due].every((id) => live.has(id))
  }
  return [...due].every((id) => live.has(id))
}

/**
 * Whether one settlement covers one due row at its obligation identity: the same
 * checked-task set for a task unit (a grown or shrunk section is a new obligation)
 * and the same reviewed-inputs digest for a whole-scope unit. A verdict-less or
 * non-terminal ERROR record never covers, and time never decides.
 */
export function settledReviewCovers(entry: ReviewSettledEntry, row: ReviewDueEntry): boolean {
  if (entry.change !== row.change) return false
  // A due row names the definition its start command runs, which is the record
  // store for a gated producer (change-intake writes spec-review): either matches.
  if (entry.definition !== row.definition && entry.store !== row.definition) return false
  if (entry.unit !== row.unit) return false
  if (row.unit === 'integration' && row.conflictAt !== undefined) {
    const conflict = entry.conflictAt
    if (
      conflict === undefined ||
      conflict.baseHead !== row.conflictAt.baseHead ||
      conflict.branchHead !== row.conflictAt.branchHead
    ) {
      return false
    }
  }
  // A transport failure that delivered no verdict is not a settlement; an
  // explicit validated policy refusal is a terminal settled outcome.
  if (
    entry.verdict === 'ERROR' &&
    entry.failureClass !== 'invalid-output' &&
    entry.policyRefusal !== true
  ) {
    return false
  }
  if (row.unit !== 'tasks') {
    return (
      row.digest !== undefined && (entry.digest === row.digest || entry.scopeDigest === row.digest)
    )
  }
  if (row.digest !== undefined) {
    return entry.digest === row.digest || entry.scopeDigest === row.digest
  }
  if (entry.covered !== undefined && row.covered !== undefined) {
    const covered = new Set(entry.covered)
    const due = new Set(row.covered)
    return covered.size === due.size && [...due].every((id) => covered.has(id))
  }
  return false
}

/**
 * The due rows no live or waiting review and no settlement already covers: a
 * unit that was started explicitly leaves the due list as its live row arrives,
 * and a settled verdict never lingers as `due, not started`.
 */
export function uncoveredDueReviews(
  due: readonly ReviewDueEntry[],
  live: readonly ReviewLiveEntry[],
  settled: readonly ReviewSettledEntry[],
): ReviewDueEntry[] {
  return due.filter(
    (row) =>
      !live.some((entry) => liveReviewCovers(entry, row)) &&
      !settled.some((entry) => settledReviewCovers(entry, row)),
  )
}

/** The settlement facts the scheduler hands the host for the retained panel. */
export interface ReviewSettlementFacts {
  readonly run: WorkflowRun
  readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR'
  readonly findings: number
  readonly classes: readonly ReviewFindingClassCount[]
  readonly attempt: number
  /** The executing review step, when the scheduler observed it. */
  readonly stepId?: string
  /** The reviewed-inputs digest the settled attempt bound, when known. */
  readonly digest?: string
  /** The scoped worktree digest the attempt bound, when its record carries one. */
  readonly scopeDigest?: string
  /** The conflict resolution identity an integration verdict covers. */
  readonly conflictAt?: MergeConflictIdentity
  /** The engine's failure class on an ERROR settlement. */
  readonly failureClass?: string
  /** Epoch milliseconds when the settlement was observed. */
  readonly settledAt: number
}

/** One pending review the host's #7 liveness projection still reports. */
export interface ReviewLiveCandidate {
  readonly run: WorkflowRun
  readonly liveness: ReviewLiveness
  /** This advance's admission is in flight, before the scheduler holds it. */
  readonly starting: boolean
}

/** The host-owned facts `live()` shapes; liveness itself is never re-derived here. */
export interface ReviewLiveSource {
  /** The pending review runs the host already tracks in memory. */
  candidatesFor(workspace: string): readonly ReviewLiveCandidate[]
  /** The installed definitions of one workspace, for the review step's scope. */
  definitionsFor(workspace: string): readonly Definition[]
  /** The current attempt's bounded assignment preview for a running review. */
  previewFor?(runId: string): string | undefined
  /** The reviewed-inputs digest the current attempt bound, for coverage identity. */
  digestFor?(runId: string): string | undefined
  /** The scoped worktree digest the current attempt bound, for whole-scope identity. */
  scopeDigestFor?(runId: string): string | undefined
  /** The conflict identity an integration attempt was prepared under. */
  conflictAtFor?(runId: string): MergeConflictIdentity | undefined
  /** Read time for the report-only expiry age; absent omits expiry fields. */
  readonly now?: number
  /** Include overdue orphaned projections as expired report-only rows. */
  readonly includeExpired?: boolean
}

/** The shared integration decision exposed to feature plugins and status reads. */
export interface IntegrationReviewStatus {
  readonly readiness: IntegrationReadiness
  readonly state: MergeStateStatus
  readonly conflictAt?: MergeConflictIdentity
}

/** The host service a feature plugin reads as `workflowsReviewStatus`. */
export interface WorkflowsReviewStatusService {
  summaries(
    workspace: string,
    changes: readonly string[],
  ): Promise<Record<string, ChangeReviewSummary>>
  /** Live entries for one workspace; an orphaned run is not returned. */
  live(workspace: string): Promise<readonly ReviewLiveEntry[]>
  /**
   * Whether the change's completed plan has a current integration-review PASS.
   * The automation monitor reads this before the archive; it writes nothing.
   */
  integrationPass(workspace: string, change: string): Promise<boolean>
  /**
   * The read-only shared integration decision: current readiness and the durable
   * merge state (`ready` or `review-required`) for the canonical change worktree.
   */
  integrationStatus(workspace: string, change: string): Promise<IntegrationReviewStatus>
  /**
   * The current `task-review` verdict of each requested tasks.md section, read
   * from one workspace's settled records. The automation's lane wait reads it in
   * each lane worktree, so only a unit that actually settled has a verdict.
   */
  sectionVerdicts(
    workspace: string,
    change: string,
    sections: readonly string[],
  ): Promise<Record<string, 'PASS' | 'FINDINGS' | 'ERROR'>>
  /** Assignment-aware read-only status bound to the dispatch worktree and inputs. */
  assignmentStatus?(
    workspace: string,
    request: AssignmentReviewRequest,
  ): Promise<AssignmentReviewStatus>
}

/** Most missing checked tasks one summary names; the card's tooltip stays bounded. */
const MAX_MISSING = 20

/** Report-only age after which an executor-less projection is reported expired. */
export const REVIEW_LIVE_EXPIRY_MS = 5 * 60 * 1000

/** Bounded reason an overdue projection is reported expired. */
const REVIEW_LIVE_EXPIRED_REASON =
  'no active executor or admission; the projected review exceeded the liveness bound'

/** Longest raw checked line a task summary repeats. */
const MAX_UNPARSED = 40

/** Longest unit label kept; the card's one review line stays one line. */
const MAX_LABEL = 80

/** Most finding classes the retained settled entry names. */
const MAX_CLASSES = 3

/** The documented bound on retained settlements in the review feed. */
export const MAX_RETAINED_REVIEWS = 200

/** Most discarded run ids remembered so a cached scan cannot resurrect one. */
const MAX_DISCARDED_REVIEWS = 500

/** Longest disk-derived identity a review feed row may carry. */
const MAX_IDENTITY = 255

/**
 * A disk-derived `runId`, `session`, or `definition` is one bounded token with no
 * path or control character: a malformed record must never carry the workspace
 * path into the feed.
 */
export function validReviewIdentity(value: string): boolean {
  if (value.length === 0 || value.length > MAX_IDENTITY) return false
  if (value.includes('/') || value.includes('\\')) return false
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) return false
  }
  return true
}

/** Bounds on the durable record scan behind the retained feed. */
const MAX_RECORD_FILES = 1_000
/** Files stat-ed before the read budget selects the newest 1,000 by modification time. */
const MAX_RECORD_SCANNED = 10_000
const MAX_RECORD_DEPTH = 6

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/** A producer timestamp is canonical only when Date.parse round-trips to the same text. */
function canonicalTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)) return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? value : undefined
}

type ReviewUnitState = NonNullable<ChangeReviewSummary['spec']>

/**
 * The local whole-spec record when it is a readable whole-scope spec record.
 * The record's digest is the artifact digest a current PASS must still match.
 */
async function readSpecState(
  workspace: string,
  change: string,
  currentDigest: string | undefined,
): Promise<ReviewUnitState | null> {
  // The gate's own reader: a linked record is not evidence, and a published
  // record stays readable at the publisher's own bound.
  const record = await readWorkspaceFile(
    workspace,
    `.dsh/workflows/records/spec-review/${change}/spec.json`,
    MAX_REVIEW_RECORD_BYTES,
  )
  if (record === undefined) {
    // A fresh clone has no local record; absence is not a failed review.
    return null
  }
  let raw: unknown
  try {
    raw = JSON.parse(record.text)
  } catch {
    return null
  }
  if (!isRecord(raw) || localRecordError(raw) !== undefined) return null
  if (raw.rule !== 'spec-review' || raw.change !== change || raw.phase !== 'spec') return null
  if (raw.scope !== 'whole') return null
  const target = isRecord(raw.target) ? raw.target : {}
  const model = nonEmpty(target.model)
  return {
    verdict: raw.verdict as ReviewUnitState['verdict'],
    current: currentDigest !== undefined && raw.digest === currentDigest,
    digest: raw.digest as string,
    ...(typeof raw.runId === 'string' && RUN_ID.test(raw.runId) ? { runId: raw.runId } : {}),
    at: String(raw.time),
    findings: Array.isArray(raw.findings) ? raw.findings.length : 0,
    reviewer: nonEmpty(raw.reviewer) ?? nonEmpty(target.provider) ?? 'reviewer',
    ...(model === undefined ? {} : { model }),
  }
}

/**
 * The local integration record when it is a readable whole-scope record of the
 * installed definition. A standard PASS uses the archive gate's shared
 * integration coverage check; FINDINGS and ERROR use the digest the record binds
 * (the scoped worktree digest when it carries one, otherwise the full
 * reviewed-input tree digest). A failed computation is not current.
 */
async function readIntegrationState(
  workspace: string,
  change: string,
  currentDigest: string | undefined,
  evidence: RecordEvidence,
  runGit: GitRunner,
  archived = false,
): Promise<ReviewUnitState | null | undefined> {
  const context = { workspace, values: { name: change } }
  const rule = resolveEvidenceText(evidence.rule, context)
  if (!rule.ok) return undefined
  const phase =
    evidence.phase === undefined
      ? { ok: true as const, text: 'spec' }
      : resolveEvidenceText(evidence.phase, context)
  if (!phase.ok) return undefined
  // The installed definition names the record; a custom path or rule governs.
  const path =
    evidence.path === undefined
      ? {
          ok: true as const,
          text: `.dsh/workflows/records/${rule.text}/${change}/${phase.text}.json`,
        }
      : resolveEvidenceText(evidence.path, context)
  if (!path.ok) return undefined
  const record = await readWorkspaceFile(workspace, path.text, MAX_REVIEW_RECORD_BYTES)
  if (record === undefined) {
    // Only a confirmed absent record is "not run"; an unreadable or oversized
    // record is a read failure and omits the unit without hiding the row.
    return (await workspaceFilePresence(workspace, path.text)) === 'absent' ? null : undefined
  }
  let raw: unknown
  try {
    raw = JSON.parse(record.text)
  } catch {
    return undefined
  }
  if (!isRecord(raw) || localRecordError(raw) !== undefined) return undefined
  if (raw.rule !== rule.text || raw.change !== change || raw.phase !== phase.text) return undefined
  if (raw.scope !== 'whole') return undefined
  if (canonicalTimestamp(raw.time) === undefined) return undefined
  if (raw.reviewer !== undefined && nonEmpty(raw.reviewer) === undefined) return undefined
  let current = archived
  if (archived) {
    // An archived change is frozen history: its last recorded verdict is final.
  } else if (raw.verdict === 'PASS' && rule.text === 'integration-review') {
    // The archive gate and managed merge share this decision: reviewer binding,
    // scoped or full digest, a verified clean base update, and any outstanding
    // review-required conflict resolution.
    const coverage = await verifyIntegrationCoverage({
      workspace,
      change,
      runGit,
      allowScopedHeadAdvance: true,
    }).catch(() => undefined)
    if (coverage?.ok === true) {
      const obligation = await conflictObligationStatus({ workspace, change, runGit }).catch(
        () => undefined,
      )
      current =
        obligation?.covered === true &&
        (coverage.cleanTransition !== true ||
          (await cleanTransitionWorktreeCurrent(workspace, change, currentDigest, raw, runGit)))
    }
  } else {
    if (currentDigest !== undefined) {
      // The gate's two branches: a scoped record binds only the change's owned
      // paths, an older record the full reviewed-input tree.
      if (typeof raw.scopeDigest === 'string') {
        const scoped = await scopedCurrentWorktreeDigest(
          workspace,
          change,
          currentDigest,
          runGit,
        ).catch(() => undefined)
        current = scoped !== undefined && raw.scopeDigest === scoped
      } else {
        const tree = await reviewInputTree(
          workspace,
          { dir: join(workspace, 'openspec', 'changes', change) },
          runGit,
          AbortSignal.timeout(60_000),
        ).catch(() => undefined)
        const digest =
          tree === undefined
            ? undefined
            : reviewDigest({ scope: 'whole', specDigest: currentDigest, tree })
        current = digest !== undefined && raw.digest === digest
      }
    }
    // A record that names its reviewed revision must be backed by the branch's
    // committed inputs, as the archive gate verifies, not only by a matching worktree.
    if (current && evidence.digest === 'current-worktree' && raw.reviewedHead !== undefined) {
      const reviewed = await reviewedRevisionError({
        workspace,
        change,
        reviewedHead: raw.reviewedHead,
        record: raw,
        runGit,
      })
      if (reviewed !== undefined) current = false
    }
  }
  const target = isRecord(raw.target) ? raw.target : {}
  const model = nonEmpty(target.model)
  return {
    verdict: raw.verdict as ReviewUnitState['verdict'],
    current,
    digest: raw.digest as string,
    ...(typeof raw.runId === 'string' && RUN_ID.test(raw.runId) ? { runId: raw.runId } : {}),
    at: String(raw.time),
    findings: Array.isArray(raw.findings) ? raw.findings.length : 0,
    reviewer: nonEmpty(raw.reviewer) ?? nonEmpty(target.provider) ?? 'reviewer',
    ...(model === undefined ? {} : { model }),
  }
}

/** Checked-task coverage by the archive gate's portable approval match. */
function taskCoverage(
  workspace: string,
  change: string,
  markdown: string,
  binding: ReviewApprovalBinding | undefined,
  changeDirectory?: string,
): NonNullable<ChangeReviewSummary['tasks']> {
  const rule = binding?.taskRule ?? 'task-review'
  const tasks: TaskLine[] = checkedTaskLines(markdown)
  const missing: string[] = []
  let checked = 0
  let passed = 0
  let at: string | undefined
  for (const task of tasks) {
    checked += 1
    const match =
      binding?.invalid === undefined
        ? portableTaskReview(workspace, change, task, rule, binding, changeDirectory)
        : { mismatch: [binding.invalid] }
    if (match.mismatch.length === 0) {
      passed += 1
      if (
        match.time !== undefined &&
        (at === undefined || Date.parse(match.time) > Date.parse(at))
      ) {
        at = match.time
      }
    } else if (missing.length < MAX_MISSING) {
      missing.push(task.number)
    }
  }
  // A checked line the task parser cannot read is an unapproved checked task,
  // exactly as the completion coverage treats it: it counts and is named raw.
  for (const line of markdown.split('\n')) {
    if (!/^\s*[-*+]\s*\[[xX]\]/u.test(line)) continue
    if (/^\s*-\s*\[[xX]\]\s+\d+(?:\.\d+)*\s+\S/u.test(line)) continue
    checked += 1
    if (missing.length < MAX_MISSING) missing.push(line.trim().slice(0, MAX_UNPARSED))
  }
  return { checked, passed, missing, ...(at === undefined ? {} : { at }) }
}

/** The host facts one summary read needs beyond the workspace itself. */
export interface ReviewSummaryOptions {
  /**
   * The installed, owned `integration-review` definition's record evidence.
   * Absent when the definition is absent, foreign, or disabled: the unit is
   * omitted because the archive gate enforces no obligation.
   */
  readonly integration?: RecordEvidence
  /** Test seam for the reviewed-input tree digest; production uses the host. */
  readonly runGit?: GitRunner
  /** Read the archived change directory instead of an active one. */
  readonly archived?: boolean
}

/**
 * The record evidence of the workspace's installed, owned `integration-review`
 * definition, or undefined when the definition is absent, foreign, or
 * disabled. Ownership is the same resolution the archive gate applies.
 */
export function integrationReviewEvidence(
  definitions: readonly Definition[],
  legacy: {
    readonly installed: ReadonlySet<string>
    readonly enabled: ReadonlySet<string>
  },
): RecordEvidence | undefined {
  const definition = definitions.find((entry) => entry.id === 'integration-review')
  if (definition === undefined) return undefined
  if (resolveOwnership(definition, legacy.installed, legacy.enabled).ownership !== 'own') {
    return undefined
  }
  const step = definition.steps.find((entry) => entry.executor === 'review')
  return step?.evidence?.kind === 'record' ? step.evidence : undefined
}

/** One change's static review state; an unknown or unreadable change is undefined. */
export async function reviewSummary(
  workspace: string,
  change: string,
  /** Test seam for the artifact digest read; production uses `currentSpecDigest`. */
  digestOf: (workspace: string, change: string) => Promise<string | undefined> = currentSpecDigest,
  options: ReviewSummaryOptions = {},
): Promise<ChangeReviewSummary | undefined> {
  const archived = options.archived === true
  const recordChange = archived ? change.replace(/^\d{4}-\d{2}-\d{2}-/u, '') : change
  if (!CHANGE_NAME.test(change) || !CHANGE_NAME.test(recordChange)) return undefined
  // A change directory that resolves outside the workspace is never a row: a
  // junction there would otherwise expose another tree's tasks to the card.
  const root = await realpath(workspace).catch(() => undefined)
  const changeDirectory = await realpath(
    archived
      ? join(workspace, 'openspec', 'changes', 'archive', change)
      : join(workspace, 'openspec', 'changes', change),
  ).catch(() => undefined)
  if (root === undefined || changeDirectory === undefined || !isInside(root, changeDirectory)) {
    return undefined
  }
  const info = await stat(changeDirectory).catch(() => undefined)
  // A missing change directory is an unknown row, not an unreviewed one.
  if (info?.isDirectory() !== true) return undefined
  const binding = reviewerBinding(workspace)
  // A failed digest read does not hide the change: it only makes `current` false.
  const currentDigest = archived
    ? await specDigest(changeDirectory).catch(() => undefined)
    : await digestOf(workspace, change).catch(() => undefined)
  const spec = await readSpecState(workspace, recordChange, currentDigest)
  let tasks: ChangeReviewSummary['tasks'] = null
  let plan: string | undefined
  try {
    plan = await readFile(join(changeDirectory, 'tasks.md'), 'utf8')
    tasks = taskCoverage(
      workspace,
      recordChange,
      plan,
      binding,
      archived ? changeDirectory : undefined,
    )
  } catch {
    // An unreadable tasks file omits the task unit instead of claiming coverage.
    tasks = null
  }
  // The obligation starts when a non-empty plan is fully checked and the
  // installed definition is owned: the same condition the archive gate binds.
  let integration: ChangeReviewSummary['integration']
  if (options.integration !== undefined && plan !== undefined) {
    const numbered = numberedTasks(plan)
    if (numbered.length > 0 && numbered.every((task) => task.checked)) {
      integration = await readIntegrationState(
        workspace,
        recordChange,
        currentDigest,
        options.integration,
        options.runGit ?? defaultGit,
        archived,
      ).catch(() => undefined)
    }
  }
  return { spec, tasks, ...(integration === undefined ? {} : { integration }) }
}

/** Per-change summaries; an unknown or unreadable row is omitted, never thrown. */
export async function summaries(
  workspace: string,
  changes: readonly string[],
  options: ReviewSummaryOptions = {},
): Promise<Record<string, ChangeReviewSummary>> {
  const result: Record<string, ChangeReviewSummary> = {}
  for (const change of changes) {
    try {
      const summary =
        (await reviewSummary(workspace, change, currentSpecDigest, options)) ??
        (await reviewSummary(workspace, change, currentSpecDigest, {
          ...options,
          archived: true,
        }))
      if (summary !== undefined) result[change] = summary
    } catch {
      // One unreadable change never fails the list request.
    }
  }
  return result
}

/**
 * The current task-review verdict of every requested section that has one. The
 * section resolves through the same parser an explicit start uses, and the
 * settled tail is newest first, so the first row for the unit is its current
 * verdict; a settlement of another checked set, or one that never settled, has
 * no current verdict at all.
 */
export async function sectionVerdicts(
  workspace: string,
  change: string,
  sections: readonly string[],
  settled: readonly ReviewSettledEntry[],
): Promise<Record<string, 'PASS' | 'FINDINGS' | 'ERROR'>> {
  const verdicts: Record<string, 'PASS' | 'FINDINGS' | 'ERROR'> = {}
  if (!CHANGE_NAME.test(change)) return verdicts
  let markdown: string
  try {
    markdown = await readFile(join(workspace, 'openspec', 'changes', change, 'tasks.md'), 'utf8')
  } catch {
    return verdicts
  }
  for (const title of sections) {
    let section: ReturnType<typeof resolveTaskSection>
    try {
      section = resolveTaskSection(markdown, title, change)
    } catch {
      continue
    }
    const unitKey = `section:${sectionRecordId(section.key)}`
    // A section whose assigned work is not all checked has no current verdict:
    // a PASS of the earlier checked tasks must never complete the newly
    // dispatched ones.
    if (section.unchecked.length > 0) continue
    // A reviewed set is current only while the section still holds exactly that
    // checked set: the engine re-reviews a grown or shrunk section.
    const current = new Set(section.covered.map((task) => task.id))
    const entry = settled.find((row) => {
      if (row.change !== change || row.unit !== 'tasks' || row.unitKey !== unitKey) return false
      if (row.covered === undefined) return false
      const reviewed = new Set(row.covered)
      return reviewed.size === current.size && [...current].every((id) => reviewed.has(id))
    })
    if (entry !== undefined) verdicts[title] = entry.verdict
  }
  return verdicts
}

export type AssignmentReviewKind = 'whole-spec' | 'section' | 'task' | 'integration'

export interface AssignmentReviewRequest {
  readonly change: string
  /** The actual dispatch worktree; absent reads the given workspace. */
  readonly worktree?: string
  readonly startingRevision?: string
  readonly kind: AssignmentReviewKind
  readonly sectionKey?: string
  readonly headingOrdinal?: number
  readonly taskId?: string
  readonly assignedTaskIds?: readonly string[]
  readonly runId?: string
  readonly reviewedInputsDigest?: string
}

export interface AssignmentReviewStatus {
  readonly status:
    | 'current-pass'
    | 'current-findings'
    | 'current-error'
    | 'pending'
    | 'missing'
    | 'stale'
  readonly current: boolean
  readonly kind: AssignmentReviewKind
  readonly change: string
  readonly worktree: string
  readonly revision?: string
  readonly sectionKey?: string
  readonly headingOrdinal?: number
  readonly checkedTaskIds?: readonly string[]
  readonly runId?: string
  readonly digest?: string
  readonly reason: string
}

function sectionReviewOfTaskSection(section: TaskSection): SectionReview {
  return {
    key: section.key,
    title: section.title,
    headingOrdinal: section.headingOrdinal,
    recordId: sectionRecordId(section.key),
    covered: section.covered.map((task) => ({
      id: task.id,
      number: task.number,
      text: task.text,
    })),
    unchecked: section.unchecked.map((task) => ({
      id: task.id,
      number: task.number,
      text: task.text,
    })),
  }
}

function reviewStepOfDefinition(
  definitions: readonly Definition[],
  id: string,
): { readonly definition: Definition; readonly step: Step } | undefined {
  const definition = definitions.find(
    (entry) => entry.id === id || entry.settings.gateIdentity === id,
  )
  const step = definition?.steps.find((entry) => entry.executor === 'review')
  return definition === undefined || step === undefined ? undefined : { definition, step }
}

/** The assignment kind a signed review run belongs to, and its stable unit key. */
function assignmentKindOfRun(
  run: WorkflowRun,
  definitions: readonly Definition[],
): { readonly kind: AssignmentReviewKind; readonly unitKey?: string } | undefined {
  const definition = definitions.find((entry) => entry.id === run.definition.id)
  const step = definition?.steps.find((entry) => entry.executor === 'review')
  const rule =
    run.reviewRule ??
    (typeof run.context.reviewRule === 'string' ? run.context.reviewRule : undefined) ??
    run.definition.id
  const taskScoped =
    step?.review?.scope === 'task' ||
    rule === 'task-review' ||
    run.reviewRule === 'task-review' ||
    run.reviewStore === 'task-review' ||
    run.definition.id === 'task-review'
  if (taskScoped) {
    if (typeof run.context.section === 'string' && run.context.section !== '') {
      return {
        kind: 'section',
        unitKey: `section:${sectionRecordId(run.context.section)}`,
      }
    }
    if (typeof run.context.taskId === 'string' && run.context.taskId !== '') {
      return { kind: 'task', unitKey: `task:${run.context.taskId}` }
    }
    return undefined
  }
  const integration =
    step?.review?.phase === 'integration' ||
    rule === 'integration-review' ||
    run.reviewRule === 'integration-review' ||
    run.reviewStore === 'integration-review' ||
    run.definition.id === 'integration-review'
  return { kind: integration ? 'integration' : 'whole-spec' }
}

function reviewRunStep(run: WorkflowRun, definitions: readonly Definition[]): RunStep | undefined {
  const definition = definitions.find((entry) => entry.id === run.definition.id)
  const declared = definition?.steps.find((entry) => entry.executor === 'review')
  return (
    (declared === undefined ? undefined : run.steps.find((entry) => entry.id === declared.id)) ??
    run.steps.find((entry) => entry.settlement !== undefined) ??
    run.steps.find((entry) => entry.state === 'failed' || entry.state === 'blocked') ??
    run.steps[0]
  )
}

function runOrder(run: WorkflowRun): readonly [number, number] {
  const created = Number.isFinite(run.createdAt) ? run.createdAt : 0
  const updated = Number.isFinite(run.updatedAt) ? run.updatedAt : created
  return [created, updated]
}

function compareOrder(left: readonly [number, number], right: readonly [number, number]): number {
  return left[0] !== right[0] ? left[0] - right[0] : left[1] - right[1]
}

function rowOrder(
  row: ReviewSettledEntry,
  runs: ReadonlyMap<string, WorkflowRun>,
): readonly [number, number] {
  const run = runs.get(row.runId)
  if (run !== undefined) return runOrder(run)
  const match = /^run-([0-9a-z]+)-[0-9a-f]{8}$/u.exec(row.runId)
  if (match?.[1] !== undefined) {
    const created = Number.parseInt(match[1], 36)
    if (Number.isFinite(created)) return [created, created]
  }
  const settled = Date.parse(row.settledAt)
  return [Number.isFinite(settled) ? settled : 0, 0]
}

function isActiveReviewRun(run: WorkflowRun, definitions: readonly Definition[]): boolean {
  if (run.status === 'cancelled') return false
  if (run.status === 'interrupted') {
    // An interrupted round with its review step still unfinished keeps the unit
    // pending: it must not restore an older PASS until it settles or is cancelled.
    const step = reviewRunStep(run, definitions)
    return step?.state === 'open' || step?.state === 'blocked'
  }
  return true
}

/** Validate the assignment binding fields every producer-written record carries. */
function assignmentBindingError(
  record: Readonly<Record<string, unknown>>,
  worktree: string,
  headingOrdinal?: number,
): string | undefined {
  if (typeof record.workspace !== 'string' || !sameWorkspace(record.workspace, worktree)) {
    return 'the review record belongs to another workspace'
  }
  const reviewedWorktree = record.reviewedWorktree
  if (typeof reviewedWorktree !== 'string' || reviewedWorktree.trim() === '') {
    return 'the review record names no reviewed worktree'
  }
  const root = worktree.replaceAll('\\', '/').replace(/\/+$/u, '').toLowerCase()
  const reviewed = reviewedWorktree.replaceAll('\\', '/').replace(/\/+$/u, '').toLowerCase()
  if (reviewed !== root && !reviewed.startsWith(`${root}/`)) {
    return 'the review record was produced in another worktree'
  }
  if (typeof record.reviewedRevision !== 'string' || record.reviewedRevision.trim() === '') {
    return 'the review record names no reviewed revision'
  }
  if (headingOrdinal !== undefined && record.headingOrdinal !== headingOrdinal) {
    return 'the review record heading ordinal differs from the assignment'
  }
  return undefined
}

/**
 * Assignment-aware read-only review status. It binds the actual dispatch
 * worktree and starting revision to the recorded review run, reviewed inputs
 * and complete current checked set. Reading never writes evidence, gates or
 * settings: every call returns a fresh observation from the filesystem.
 */
export async function assignmentReviewStatus(
  workspace: string,
  request: AssignmentReviewRequest,
  options: {
    readonly runGit?: GitRunner
    readonly definitions?: readonly Definition[]
    readonly authenticatedRun?: AuthenticatedRunReader
  } = {},
): Promise<AssignmentReviewStatus> {
  const worktree = request.worktree ?? workspace
  const result = (
    status: AssignmentReviewStatus['status'],
    reason: string,
    extra: Partial<AssignmentReviewStatus> = {},
  ): AssignmentReviewStatus => ({
    status,
    current: status.startsWith('current-'),
    kind: request.kind,
    change: request.change,
    worktree,
    reason,
    ...extra,
  })
  if (!CHANGE_NAME.test(request.change)) return result('missing', 'invalid change name')
  const info = await stat(worktree).catch(() => undefined)
  if (info?.isDirectory() !== true) {
    return result('missing', `the assigned worktree ${worktree} does not exist`)
  }
  const git = options.runGit ?? defaultGit
  const definitions = options.definitions ?? []
  const revision = await git(['rev-parse', 'HEAD'], worktree)
    .then((raw) => raw.toString('utf8').trim())
    .catch(() => undefined)
  const revisionExtra = revision === undefined ? {} : { revision }
  if (request.startingRevision !== undefined) {
    if (revision === undefined) {
      return result(
        'stale',
        'the worktree revision cannot be verified against the assigned starting revision',
      )
    }
    if (revision !== request.startingRevision) {
      const descends = await git(
        ['merge-base', '--is-ancestor', request.startingRevision, revision],
        worktree,
      )
        .then(() => true)
        .catch(() => false)
      if (!descends) {
        return result(
          'stale',
          `the worktree is at ${revision}, which cannot be verified as containing the assigned starting revision ${request.startingRevision}`,
          { revision },
        )
      }
    }
  }
  const settled = await settledFromRecords(worktree, definitions, options.authenticatedRun)
  // Authenticated review runs are the per-run authority: an older published
  // PASS never hides a newer applicable run of the same unit.
  const runsById = new Map<string, WorkflowRun>()
  if (options.authenticatedRun !== undefined) {
    const reader = options.authenticatedRun
    const readRun = async (runId: string): Promise<void> => {
      if (runsById.has(runId) || !RUN_ID.test(runId)) return
      const run = await reader(worktree, runId).catch(() => undefined)
      if (run !== undefined && sameWorkspace(run.workspaceKey, worktree)) {
        runsById.set(run.id, run)
      }
    }
    if (request.runId !== undefined) await readRun(request.runId)
    const names = await readdir(join(worktree, '.dsh', 'workflows', 'runs')).catch(() => [])
    for (const name of names.sort()) {
      if (name.endsWith('.json')) await readRun(name.slice(0, -'.json'.length))
    }
  }
  const applicableRuns: Array<{ readonly run: WorkflowRun; readonly unitKey?: string }> = []
  for (const run of runsById.values()) {
    if (!isActiveReviewRun(run, definitions)) continue
    if (typeof run.context.name !== 'string' || run.context.name !== request.change) continue
    const kind = assignmentKindOfRun(run, definitions)
    if (kind === undefined || kind.kind !== request.kind) continue
    if (request.kind === 'section' && kind.unitKey === undefined) continue
    if (request.kind === 'task' && kind.unitKey !== `task:${request.taskId ?? ''}`) continue
    applicableRuns.push({
      run,
      ...(kind.unitKey === undefined ? {} : { unitKey: kind.unitKey }),
    })
  }
  applicableRuns.sort((left, right) => compareOrder(runOrder(right.run), runOrder(left.run)))
  const newestRun = applicableRuns[0]?.run
  const requestedRunIsApplicable =
    request.runId !== undefined && applicableRuns.some((entry) => entry.run.id === request.runId)
  const runIsIssuedForRequested =
    newestRun !== undefined &&
    (request.runId === undefined || request.runId === newestRun.id || requestedRunIsApplicable)
  const rejectUnknownRun = (
    extra: Partial<AssignmentReviewStatus>,
  ): AssignmentReviewStatus | undefined => {
    if (request.runId === undefined || requestedRunIsApplicable) return undefined
    return result('stale', `no recorded review run ${request.runId} matches this assignment`, extra)
  }

  if (request.kind === 'whole-spec' || request.kind === 'integration') {
    const integration =
      definitions.length === 0
        ? undefined
        : integrationReviewEvidence(definitions, {
            installed: new Set(definitions.map((entry) => entry.id)),
            enabled: new Set(definitions.map((entry) => entry.id)),
          })
    const summary = await reviewSummary(worktree, request.change, currentSpecDigest, {
      runGit: git,
      ...(integration === undefined ? {} : { integration }),
    }).catch(() => undefined)
    const unit = request.kind === 'integration' ? summary?.integration : summary?.spec
    const unitKind = request.kind === 'integration' ? 'integration' : 'spec'
    const expectedStore = request.kind === 'integration' ? 'integration-review' : 'spec-review'
    const rows = settled
      .filter(
        (entry) =>
          entry.change === request.change &&
          entry.unit === unitKind &&
          entry.store === expectedStore,
      )
      .sort((left, right) => compareOrder(rowOrder(right, runsById), rowOrder(left, runsById)))
    if (unit === undefined || unit === null) {
      if (runIsIssuedForRequested && newestRun !== undefined) {
        const step = reviewRunStep(newestRun, definitions)
        if (newestRun.status === 'running' || step?.state === 'open' || step?.state === 'blocked') {
          return result(
            'pending',
            `the newer ${request.kind} review run ${newestRun.id} is still running`,
            {
              ...revisionExtra,
              runId: newestRun.id,
            },
          )
        }
      }
      return result('missing', `no ${request.kind} review record exists in the assigned worktree`, {
        ...revisionExtra,
      })
    }
    const newestRow = rows[0]
    if (
      newestRun !== undefined &&
      newestRun.id !== newestRow?.runId &&
      (newestRow === undefined ||
        compareOrder(runOrder(newestRun), rowOrder(newestRow, runsById)) > 0)
    ) {
      const rejected = rejectUnknownRun({ ...revisionExtra })
      if (rejected !== undefined) return rejected
      const step = reviewRunStep(newestRun, definitions)
      const verdict = step?.settlement?.verdict
      const runDigest = step?.evidence?.digest
      const runExtra = {
        ...revisionExtra,
        runId: newestRun.id,
        ...(runDigest === undefined ? {} : { digest: runDigest }),
      }
      if (verdict === 'FINDINGS' || verdict === 'ERROR') {
        return result(
          verdict === 'FINDINGS' ? 'current-findings' : 'current-error',
          `the newer ${request.kind} review run ${newestRun.id} settled on ${verdict}`,
          runExtra,
        )
      }
      if (newestRun.status === 'running' || step?.state === 'open' || step?.state === 'blocked') {
        return result(
          'pending',
          `the newer ${request.kind} review run ${newestRun.id} is still running`,
          { ...revisionExtra, runId: newestRun.id },
        )
      }
      if (newestRun.status === 'failed') {
        return result(
          'current-error',
          `the newer ${request.kind} review run ${newestRun.id} failed without a current PASS`,
          runExtra,
        )
      }
      return result(
        'stale',
        `the newer ${request.kind} review run ${newestRun.id} has no current verified PASS record`,
        runExtra,
      )
    }
    const row = newestRow ?? {
      runId: unit.runId,
      digest: unit.digest,
      verdict: unit.verdict,
      settledAt: unit.at,
    }
    if (request.runId !== undefined && row.runId !== request.runId) {
      if (newestRun !== undefined && request.runId === newestRun.id) {
        // The requested run has not published its own record yet.
        return result('pending', `the review run ${request.runId} has no published record yet`, {
          ...revisionExtra,
          runId: request.runId,
        })
      }
      if (row.verdict === 'PASS') {
        return result(
          'stale',
          row.runId === undefined
            ? `no recorded review run ${request.runId} matches this assignment`
            : `the recorded review run is ${row.runId}, not ${request.runId}`,
          { ...revisionExtra, ...(row.runId === undefined ? {} : { runId: row.runId }) },
        )
      }
    }
    if (
      request.reviewedInputsDigest !== undefined &&
      unit.digest !== request.reviewedInputsDigest
    ) {
      return result('stale', 'the reviewed inputs digest differs from the current inputs', {
        ...revisionExtra,
        ...(unit.digest === undefined ? {} : { digest: unit.digest }),
      })
    }
    if (!unit.current) {
      return result('stale', `the ${request.kind} review evidence is for another input digest`, {
        ...revisionExtra,
        ...(unit.digest === undefined ? {} : { digest: unit.digest }),
      })
    }
    const recordPath = localReviewRecordPath({
      definition: expectedStore,
      change: request.change,
      scope: 'whole',
      ...(request.kind === 'integration' ? { phase: 'integration' } : { phase: 'spec' }),
    })
    const read = await readWorkspaceFile(worktree, recordPath, MAX_REVIEW_RECORD_BYTES)
    let raw: unknown
    try {
      raw = read === undefined ? undefined : JSON.parse(read.text)
    } catch {
      raw = undefined
    }
    if (!isRecord(raw) || localRecordError(raw) !== undefined) {
      return result('stale', 'the current review record is unreadable or invalid', revisionExtra)
    }
    if (
      raw.change !== request.change ||
      raw.scope !== 'whole' ||
      raw.phase !== (request.kind === 'integration' ? 'integration' : 'spec') ||
      raw.rule !== expectedStore ||
      raw.digest !== unit.digest ||
      raw.verdict !== unit.verdict
    ) {
      return result('stale', 'the review record does not match the verified unit', revisionExtra)
    }
    const binding = assignmentBindingError(raw, worktree)
    if (binding !== undefined) return result('stale', binding, revisionExtra)
    const status =
      unit.verdict === 'PASS'
        ? 'current-pass'
        : unit.verdict === 'FINDINGS'
          ? 'current-findings'
          : 'current-error'
    return result(status, `current ${request.kind} ${unit.verdict} on the reviewed inputs`, {
      ...revisionExtra,
      ...(unit.digest === undefined ? {} : { digest: unit.digest }),
      ...(typeof raw.runId === 'string' && RUN_ID.test(raw.runId) ? { runId: raw.runId } : {}),
    })
  }
  let markdown: string
  try {
    markdown = await readFile(
      join(worktree, 'openspec', 'changes', request.change, 'tasks.md'),
      'utf8',
    )
  } catch {
    return result('missing', 'tasks.md is missing or unreadable in the assigned worktree')
  }
  if (request.kind === 'section') {
    if (request.sectionKey === undefined)
      return result('missing', 'a section assignment needs its section key')
    let section: ReturnType<typeof resolveTaskSection>
    try {
      section = resolveTaskSection(markdown, request.sectionKey, request.change)
    } catch (error) {
      return result('missing', error instanceof Error ? error.message : String(error))
    }
    const checked = section.covered.map((task) => task.id)
    const extra = {
      ...revisionExtra,
      sectionKey: section.key,
      headingOrdinal: section.headingOrdinal,
      checkedTaskIds: checked,
    }
    if (request.headingOrdinal !== undefined && request.headingOrdinal !== section.headingOrdinal) {
      return result(
        'stale',
        'the resolved section heading ordinal differs from the assignment',
        extra,
      )
    }
    if (
      request.assignedTaskIds !== undefined &&
      !request.assignedTaskIds.every((id) => checked.includes(id))
    ) {
      return result('stale', 'the section checked set does not include every assigned task', extra)
    }
    const unitKey = `section:${sectionRecordId(section.key)}`
    return await taskAssignmentStatus({
      request,
      result,
      worktree,
      git,
      definitions,
      unitKind: 'tasks',
      unitKey,
      recordId: sectionRecordId(section.key),
      checked,
      section: sectionReviewOfTaskSection(section),
      headingOrdinal: section.headingOrdinal,
      settled,
      runsById,
      applicableRuns,
      newestRun,
      requestedRunIsApplicable,
      revisionExtra,
      baseExtra: extra,
    })
  }
  if (request.taskId === undefined) return result('missing', 'a task assignment needs its task id')
  const task = taskOf(worktree, request.change, request.taskId)
  const checked = numberedTasks(markdown)
    .filter((entry) => entry.checked)
    .map((entry) => entry.id)
  const extra = {
    ...revisionExtra,
    checkedTaskIds: checked,
  }
  if (task === undefined || !checked.includes(request.taskId)) {
    return result('stale', 'the assigned task is no longer a checked task in the worktree', extra)
  }
  if (
    request.assignedTaskIds !== undefined &&
    (!request.assignedTaskIds.includes(request.taskId) ||
      !request.assignedTaskIds.every((id) => checked.includes(id)))
  ) {
    return result('stale', 'the task assignment names another assigned id', extra)
  }
  return await taskAssignmentStatus({
    request,
    result,
    worktree,
    git,
    definitions,
    unitKind: 'tasks',
    unitKey: `task:${request.taskId}`,
    recordId: request.taskId,
    checked: [request.taskId],
    settled,
    runsById,
    applicableRuns,
    newestRun,
    requestedRunIsApplicable,
    revisionExtra,
    baseExtra: extra,
  })
}

interface TaskAssignmentInput {
  readonly request: AssignmentReviewRequest
  readonly result: (
    status: AssignmentReviewStatus['status'],
    reason: string,
    extra?: Partial<AssignmentReviewStatus>,
  ) => AssignmentReviewStatus
  readonly worktree: string
  readonly git: GitRunner
  readonly definitions: readonly Definition[]
  readonly unitKind: 'tasks'
  readonly unitKey: string
  readonly recordId: string
  readonly checked: readonly string[]
  readonly section?: SectionReview
  readonly headingOrdinal?: number
  readonly settled: readonly ReviewSettledEntry[]
  readonly runsById: ReadonlyMap<string, WorkflowRun>
  readonly applicableRuns: readonly { readonly run: WorkflowRun; readonly unitKey?: string }[]
  readonly newestRun: WorkflowRun | undefined
  readonly requestedRunIsApplicable: boolean
  readonly revisionExtra: Partial<AssignmentReviewStatus>
  readonly baseExtra: Partial<AssignmentReviewStatus>
}

async function taskAssignmentStatus(input: TaskAssignmentInput): Promise<AssignmentReviewStatus> {
  const { request, result, worktree, git, definitions, baseExtra } = input
  const review = reviewStepOfDefinition(definitions, 'task-review')
  if (review === undefined) {
    return result(
      'stale',
      'the task-review definition is unavailable, so current inputs cannot be verified',
      baseExtra,
    )
  }
  const currentDigests: readonly string[] = await currentReviewUnitDigests({
    workspace: worktree,
    change: request.change,
    step: review.step,
    ...(input.section === undefined ? {} : { section: input.section }),
    runGit: git,
  }).catch((): readonly string[] => [])
  const rows = input.settled
    .filter(
      (entry) =>
        entry.change === request.change &&
        entry.unit === input.unitKind &&
        entry.unitKey === input.unitKey,
    )
    .sort((left, right) =>
      compareOrder(rowOrder(right, input.runsById), rowOrder(left, input.runsById)),
    )
  const newestRow = rows[0]
  const newestRun = input.newestRun
  const rejectUnknownRun = (): AssignmentReviewStatus | undefined => {
    if (request.runId === undefined || input.requestedRunIsApplicable) return undefined
    return result('stale', `no recorded review run ${request.runId} matches this assignment`, {
      ...baseExtra,
    })
  }
  if (
    newestRun !== undefined &&
    newestRun.id !== newestRow?.runId &&
    (newestRow === undefined ||
      compareOrder(runOrder(newestRun), rowOrder(newestRow, input.runsById)) > 0)
  ) {
    const rejected = rejectUnknownRun()
    if (rejected !== undefined) return rejected
    const step = reviewRunStep(newestRun, definitions)
    const verdict = step?.settlement?.verdict
    const runDigest = step?.evidence?.digest
    const runExtra: Partial<AssignmentReviewStatus> = {
      ...baseExtra,
      runId: newestRun.id,
      ...(runDigest === undefined ? {} : { digest: runDigest }),
    }
    if (verdict === 'FINDINGS' || verdict === 'ERROR') {
      if (runDigest !== undefined && !currentDigests.includes(runDigest)) {
        return result(
          'stale',
          'the newer review run verdict is for another reviewed inputs digest',
          runExtra,
        )
      }
      if (runDigest === undefined && currentDigests.length === 0) {
        return result(
          'stale',
          'the current reviewed inputs cannot be computed for the newer review run verdict',
          runExtra,
        )
      }
      return result(
        verdict === 'FINDINGS' ? 'current-findings' : 'current-error',
        `the newer ${request.kind} review run ${newestRun.id} settled on ${verdict}`,
        runExtra,
      )
    }
    if (newestRun.status === 'running' || step?.state === 'open' || step?.state === 'blocked') {
      return result('pending', `the newer review run ${newestRun.id} is still running`, {
        ...baseExtra,
        runId: newestRun.id,
      })
    }
    if (newestRun.status === 'failed') {
      return result('current-error', `the newer review run ${newestRun.id} failed`, runExtra)
    }
    return result(
      'stale',
      `the newer review run ${newestRun.id} has no current verified PASS record`,
      runExtra,
    )
  }
  if (newestRow === undefined) {
    if (newestRun !== undefined && newestRun.status === 'running') {
      const rejected = rejectUnknownRun()
      if (rejected !== undefined) return rejected
      return result('pending', `the review run ${newestRun.id} is still running`, {
        ...baseExtra,
        runId: newestRun.id,
      })
    }
    if (rows.length === 0) {
      return result(
        'pending',
        `no settled ${request.kind} review covers this assignment`,
        baseExtra,
      )
    }
  }
  const row = newestRow as ReviewSettledEntry
  if (request.runId !== undefined && row.runId !== request.runId) {
    if (row.verdict === 'PASS') {
      return result(
        'stale',
        row.runId === undefined
          ? `no recorded review run ${request.runId} matches this assignment`
          : `the recorded review run is ${row.runId}, not ${request.runId}`,
        { ...baseExtra, ...(row.runId === undefined ? {} : { runId: row.runId }) },
      )
    }
  }
  if (
    row.verdict === 'PASS' &&
    request.startingRevision !== undefined &&
    request.runId === undefined
  ) {
    return result(
      'pending',
      'the assignment has no recorded workflow run id to confirm this PASS',
      baseExtra,
    )
  }
  const covered = new Set(row.covered ?? [])
  if (covered.size !== input.checked.length || !input.checked.every((id) => covered.has(id))) {
    return result('stale', 'the settled review covered another checked task set', {
      ...baseExtra,
      runId: row.runId,
    })
  }
  if (currentDigests.length === 0) {
    return result(
      'stale',
      'the current reviewed inputs cannot be computed, so the review cannot be verified',
      { ...baseExtra, runId: row.runId },
    )
  }
  if (row.digest === undefined || !currentDigests.includes(row.digest)) {
    return result('stale', 'the settled review digest does not match the current reviewed inputs', {
      ...baseExtra,
      runId: row.runId,
      ...(row.digest === undefined ? {} : { digest: row.digest }),
    })
  }
  if (request.reviewedInputsDigest !== undefined && row.digest !== request.reviewedInputsDigest) {
    return result('stale', 'the recorded review bound another reviewed inputs digest', {
      ...baseExtra,
      runId: row.runId,
      digest: row.digest,
    })
  }
  const recordPath = localReviewRecordPath({
    definition: row.store ?? 'task-review',
    change: request.change,
    scope: 'task',
    taskId: input.recordId,
  })
  const read = await readWorkspaceFile(worktree, recordPath, MAX_REVIEW_RECORD_BYTES)
  let raw: unknown
  try {
    raw = read === undefined ? undefined : JSON.parse(read.text)
  } catch {
    raw = undefined
  }
  if (!isRecord(raw) || localRecordError(raw) !== undefined) {
    return result('stale', 'the current review record is unreadable or invalid', {
      ...baseExtra,
      runId: row.runId,
    })
  }
  const expectedRule = reviewIdentityOf(review.definition, review.step)
  if (
    raw.rule !== expectedRule ||
    raw.change !== request.change ||
    raw.scope !== 'task' ||
    raw.phase !== 'task' ||
    raw.taskId !== input.recordId ||
    raw.digest !== row.digest ||
    raw.verdict !== row.verdict
  ) {
    return result('stale', 'the review record does not match the verified unit', {
      ...baseExtra,
      runId: row.runId,
    })
  }
  const binding = assignmentBindingError(raw, worktree, input.headingOrdinal)
  if (binding !== undefined) {
    return result('stale', binding, { ...baseExtra, runId: row.runId })
  }
  const status =
    row.verdict === 'PASS'
      ? 'current-pass'
      : row.verdict === 'FINDINGS'
        ? 'current-findings'
        : 'current-error'
  return result(status, `current ${request.kind} ${row.verdict} for the assigned checked set`, {
    ...baseExtra,
    runId: row.runId,
    digest: row.digest,
  })
}

/** The unit one review step produces; a custom whole-scope phase reads as spec. */
function unitOf(step: Step): ReviewLiveEntry['unit'] {
  if (step.review?.scope === 'task') return 'tasks'
  return step.review?.phase === 'integration' ? 'integration' : 'spec'
}

function coverageObligationOf(definition: Definition | undefined): boolean {
  return (definition?.steps ?? []).some(
    (step) => step.evidence?.kind === 'check' && step.evidence.source === 'task-review-coverage',
  )
}

/** One review step's bounded diagnostics; legacy or absent facts expose nothing. */
function stepDiagnostics(
  step: RunStep | undefined,
  definition: Definition | undefined,
): Pick<ReviewLiveEntry, 'reviewMode' | 'fallbackReason' | 'durations'> {
  if (step === undefined) return {}
  if (
    step.reviewMode === undefined &&
    step.fallbackReason === undefined &&
    step.phases === undefined
  ) {
    return {}
  }
  const reviewMode =
    step.reviewMode === 'snapshot' || step.reviewMode === 'live' ? step.reviewMode : undefined
  const fallbackReason = snapshotFallbackCategoryOf(step.fallbackReason)
  return {
    ...(reviewMode === undefined ? {} : { reviewMode }),
    ...(fallbackReason === undefined ? {} : { fallbackReason }),
    durations: reviewDurationsView(
      step.phases,
      coverageObligationOf(definition) || step.phases?.coverageAt !== undefined,
    ),
  }
}

interface ReviewEntryIdentity {
  readonly stepId?: string
  readonly covered?: readonly string[]
}

/** The signed step identity behind one in-memory row; never serialized. */
const reviewEntryIdentities = new WeakMap<object, ReviewEntryIdentity>()

function rememberReviewIdentity<T extends object>(entry: T, identity: ReviewEntryIdentity): T {
  reviewEntryIdentities.set(entry, identity)
  return entry
}

function copyReviewIdentity<T extends object>(from: object, to: T): T {
  const identity = reviewEntryIdentities.get(from)
  if (identity !== undefined) reviewEntryIdentities.set(to, identity)
  return to
}

function settledEntryKey(entry: Pick<ReviewSettledEntry, 'runId' | 'unit'>): string {
  const identity = reviewEntryIdentities.get(entry)
  return `${entry.runId}\u0000${entry.unit}${identity?.stepId === undefined ? '' : `\u0000${identity.stepId}`}`
}

function reviewStepForEntry(
  definition: Definition,
  entry: Pick<ReviewLiveEntry, 'unit' | 'store'> & object,
): Step | undefined {
  const steps = definition.steps.filter((step) => step.executor === 'review')
  if (steps.length === 0) return undefined
  const identity = reviewEntryIdentities.get(entry)
  if (identity?.stepId !== undefined) {
    const step = steps.find((candidate) => candidate.id === identity.stepId)
    if (step === undefined || unitOf(step) !== entry.unit) return undefined
    if (entry.store !== undefined && reviewStoreOf(definition, step) !== entry.store) {
      return undefined
    }
    return step
  }
  // Rows restored from disk carry their exact signed step; a plain row is
  // accepted only when unit and store identify one review step unambiguously.
  const matches = steps.filter(
    (step) =>
      unitOf(step) === entry.unit &&
      (entry.store === undefined || reviewStoreOf(definition, step) === entry.store),
  )
  return matches.length === 1 ? matches[0] : undefined
}

type DiagnosticFields = {
  readonly reviewMode?: ReviewLiveEntry['reviewMode']
  readonly fallbackReason?: ReviewLiveEntry['fallbackReason']
  readonly durations?: ReviewLiveEntry['durations']
}

function withoutDiagnostics<T extends DiagnosticFields>(entry: T): T {
  const { reviewMode: _mode, fallbackReason: _reason, durations: _durations, ...rest } = entry
  return rest as T
}

type AuthenticatedRunReader = (workspace: string, runId: string) => Promise<WorkflowRun | undefined>

/** Resolve one entry's diagnostics from the authenticated run's own step. */
async function verifiedDiagnostics(
  workspace: string,
  entry: Pick<
    ReviewLiveEntry,
    | 'runId'
    | 'session'
    | 'change'
    | 'definition'
    | 'store'
    | 'unit'
    | 'unitKey'
    | 'covered'
    | 'reviewMode'
    | 'fallbackReason'
    | 'durations'
  >,
  definitions: readonly Definition[],
  authenticatedRun: AuthenticatedRunReader,
): Promise<Pick<ReviewLiveEntry, 'reviewMode' | 'fallbackReason' | 'durations'>> {
  const definition = definitions.find((candidate) => candidate.id === entry.definition)
  if (definition === undefined) return {}
  const run = await authenticatedRun(workspace, entry.runId).catch(() => undefined)
  const identity = reviewEntryIdentities.get(entry)
  const expectedCovered = identity?.covered ?? entry.covered
  if (
    run === undefined ||
    run.id !== entry.runId ||
    run.definition.id !== definition.id ||
    run.context.name !== entry.change ||
    (entry.session !== '' && run.session !== entry.session) ||
    (entry.unitKey !== undefined && entry.unitKey !== unitKeyOf(run.context)) ||
    (expectedCovered !== undefined &&
      (() => {
        const actual = new Set(coveredIdsOf(run.context))
        const expected = new Set(expectedCovered)
        return actual.size !== expected.size || [...expected].some((id) => !actual.has(id))
      })())
  ) {
    return {}
  }
  const step = reviewStepForEntry(definition, entry)
  if (step === undefined) return {}
  return stepDiagnostics(
    run.steps.find((candidate) => candidate.id === step.id),
    definition,
  )
}

function withVerifiedDiagnostics<T extends DiagnosticFields>(
  entry: T,
  diagnostics: Pick<ReviewLiveEntry, 'reviewMode' | 'fallbackReason' | 'durations'>,
): T {
  return copyReviewIdentity(entry, { ...withoutDiagnostics(entry), ...diagnostics })
}

/**
 * Re-read the authenticated run for every live row at the read boundary, so a
 * modified or removed run file supplies no stale or forged diagnostics.
 */
export async function enrichLiveReviewDiagnostics(
  workspace: string,
  entries: readonly ReviewLiveEntry[],
  definitions: readonly Definition[],
  authenticatedRun: AuthenticatedRunReader,
): Promise<ReviewLiveEntry[]> {
  return await Promise.all(
    entries.map(async (entry) =>
      withVerifiedDiagnostics(
        entry,
        await verifiedDiagnostics(workspace, entry, definitions, authenticatedRun),
      ),
    ),
  )
}

/** Re-read the authenticated run for every retained row at the read boundary. */
export async function enrichSettledReviewDiagnostics(
  workspace: string,
  entries: readonly ReviewSettledEntry[],
  definitions: readonly Definition[],
  authenticatedRun: AuthenticatedRunReader,
): Promise<ReviewSettledEntry[]> {
  return await Promise.all(
    entries.map(async (entry) =>
      withVerifiedDiagnostics(
        entry,
        await verifiedDiagnostics(workspace, entry, definitions, authenticatedRun),
      ),
    ),
  )
}

/**
 * The bounded label the live route may return. User text never carries a machine
 * path off the host: the requesting workspace is the path the route knows, and a
 * drive or UNC path is hidden wherever it appears.
 */
export function redactReviewLabel(text: string, workspace: string): string | undefined {
  // Windows paths match case-insensitively with either slash at each separator.
  const pattern = workspace === '' ? undefined : workspacePattern(workspace)
  let safe = text
  if (pattern !== undefined) safe = safe.replace(pattern, '[path]')
  safe = safe
    .replace(/\b[A-Za-z]:[\\/][^\s"'<>|]*/gu, '[path]')
    .replace(/\\\\[^\s"'<>|]+/gu, '[path]')
  // The cap applies after redaction: a quoted credential cut mid-value would no
  // longer match the sanitizer and would leak its prefix.
  const bounded = sanitizeReviewText(safe.trim(), MAX_LABEL)
  return bounded === '' ? undefined : bounded
}

/**
 * Workspace-aware, credential-aware redaction with a separate length cap: the
 * exact workspace is replaced first (so a path adjacent to punctuation still
 * matches), then the shared sanitizer redacts credentials and drive/UNC paths
 * before the length bound is applied.
 */
export function sanitizeReviewTextForWorkspace(
  text: string,
  workspace: string,
  maximum = 2_000,
): string {
  // Windows paths match case-insensitively with either slash at each separator.
  const pattern = workspace === '' ? undefined : workspacePattern(workspace)
  let safe = text
  if (pattern !== undefined) safe = safe.replace(pattern, '[path]')
  return sanitizeReviewText(safe, maximum)
}

/** The stable unit key a run's context names: a section hash or one task id. */
function unitKeyOf(context: Readonly<Record<string, unknown>>): string | undefined {
  const section = context.section
  if (typeof section === 'string' && section !== '') {
    // The public row carries only the synthetic record id, never headline text
    // that a display sanitizer has not seen.
    return `section:${sectionRecordId(section)}`
  }
  const taskId = context.taskId
  if (typeof taskId === 'string' && taskId !== '') return `task:${taskId}`
  return undefined
}

/** The checked task ids one run's context records as its coverage. */
function coveredIdsOf(context: Readonly<Record<string, unknown>>): string[] {
  const ids = Array.isArray(context.taskIds)
    ? context.taskIds.filter((entry): entry is string => typeof entry === 'string')
    : []
  // A section run names the section by its record id in taskId; only an
  // individual task run's taskId is covered work.
  if (Array.isArray(context.taskIds)) return ids
  if (typeof context.taskId === 'string' && !ids.includes(context.taskId)) ids.push(context.taskId)
  return ids
}

/** The bounded unit label: a section title, or a task number and text for one task. */
function labelOf(
  workspace: string,
  change: string,
  context: Readonly<Record<string, unknown>>,
): string | undefined {
  const title = context.sectionTitle
  if (typeof title === 'string' && title.trim() !== '') return redactReviewLabel(title, workspace)
  // An individual task run records only its id; resolve the task so the card
  // can name it instead of showing a bare task unit.
  const taskId = context.taskId
  if (typeof taskId !== 'string') return undefined
  const task = taskOf(workspace, change, taskId)
  return task === undefined
    ? undefined
    : redactReviewLabel(`${task.number} ${task.text}`, workspace)
}

/**
 * One entry per live or waiting review in the workspace. The #7 projection
 * decides the state and the host's admission set decides `starting`; an
 * orphaned run with no executor is never reported.
 */
export function live(workspace: string, source: ReviewLiveSource): ReviewLiveEntry[] {
  const definitions = source.definitionsFor(workspace)
  const running: ReviewLiveEntry[] = []
  const waiting: ReviewLiveEntry[] = []
  for (const { run, liveness, starting } of source.candidatesFor(workspace)) {
    const orphaned = liveness.state === 'orphaned'
    if (orphaned && source.includeExpired !== true) continue
    const change = typeof run.context.name === 'string' ? run.context.name : ''
    if (!CHANGE_NAME.test(change)) continue
    const definition = definitions.find((entry) => entry.id === run.definition.id)
    const reviewSteps = definition?.steps.filter((entry) => entry.executor === 'review') ?? []
    // The running phase owns the live row: the first review step may be closed.
    const step =
      reviewSteps.find((entry) => {
        const row = run.steps.find((candidate) => candidate.id === entry.id)
        return row !== undefined && (row.state === 'open' || row.state === 'blocked')
      }) ?? reviewSteps[0]
    const stored = step === undefined ? undefined : run.steps.find((entry) => entry.id === step.id)
    if (definition === undefined || step === undefined || stored === undefined) continue
    const attemptStartedAt =
      typeof stored.requestedAt === 'number' && Number.isFinite(stored.requestedAt)
        ? stored.requestedAt
        : run.createdAt
    const ageMs =
      source.now !== undefined && Number.isFinite(source.now)
        ? Math.max(0, source.now - attemptStartedAt)
        : undefined
    const expired = orphaned && ageMs !== undefined && ageMs >= REVIEW_LIVE_EXPIRY_MS
    if (orphaned && !expired) continue
    const label = labelOf(workspace, change, run.context)
    const unitKey = unitKeyOf(run.context)
    const covered = coveredIdsOf(run.context)
    const preview = source.previewFor?.(run.id)
    const entry: ReviewLiveEntry = {
      session: run.session,
      runId: run.id,
      change,
      definition: run.definition.id,
      store: reviewStoreOf(definition, step),
      unit: unitOf(step),
      ...(unitKey === undefined ? {} : { unitKey }),
      ...(label === undefined ? {} : { label }),
      title: definition.name,
      ...(covered.length === 0 ? {} : { covered }),
      ...(() => {
        const digest = source.digestFor?.(run.id)
        return digest === undefined ? {} : { digest }
      })(),
      ...(() => {
        const scopeDigest = source.scopeDigestFor?.(run.id)
        return scopeDigest === undefined ? {} : { scopeDigest }
      })(),
      ...(() => {
        const conflictAt = source.conflictAtFor?.(run.id)
        return conflictAt === undefined ? {} : { conflictAt }
      })(),
      ...(preview === undefined ? {} : { prompt: sanitizeReviewText(preview) }),
      state: starting ? 'starting' : orphaned ? 'live' : liveness.state,
      attempt: stored.attempts ?? liveness.attempt ?? 1,
      since: new Date(run.createdAt).toISOString(),
      ...stepDiagnostics(stored, definition),
      ...(ageMs === undefined ? {} : { ageMs }),
      ...(expired ? { expired: true, expiryReason: REVIEW_LIVE_EXPIRED_REASON } : {}),
    }
    rememberReviewIdentity(entry, { stepId: step.id, covered })
    // A unit can be both running and waited on; the first entry a client picks
    // for that unit must be the running one, never its waiter.
    if (liveness.state === 'waiting') waiting.push(entry)
    else running.push(entry)
  }
  return [...running, ...waiting]
}

/**
 * One settled review for the retained header panel. A run without its definition
 * or review step builds no entry, and a settlement never retains the live prompt
 * preview: that window closes with the review.
 */
export function settled(
  workspace: string,
  facts: ReviewSettlementFacts,
  definitions: readonly Definition[],
): ReviewSettledEntry | undefined {
  const run = facts.run
  const change = typeof run.context.name === 'string' ? run.context.name : ''
  if (!CHANGE_NAME.test(change)) return undefined
  const definition = definitions.find((entry) => entry.id === run.definition.id)
  const reviewSteps = definition?.steps.filter((entry) => entry.executor === 'review') ?? []
  // The scheduler names the executing step; two review phases of one run must
  // not collapse onto the first one.
  const step =
    (facts.stepId === undefined
      ? undefined
      : reviewSteps.find((entry) => entry.id === facts.stepId)) ?? reviewSteps[0]
  if (definition === undefined || step === undefined) return undefined
  const label = labelOf(workspace, change, run.context)
  const unitKey = unitKeyOf(run.context)
  const covered = coveredIdsOf(run.context)
  const stored = run.steps.find((entry) => entry.id === step.id)
  const entry: ReviewSettledEntry = {
    session: run.session,
    runId: run.id,
    change,
    definition: run.definition.id,
    store: reviewStoreOf(definition, step),
    unit: unitOf(step),
    ...(unitKey === undefined ? {} : { unitKey }),
    ...(label === undefined ? {} : { label }),
    title: definition.name,
    ...(covered.length === 0 ? {} : { covered }),
    ...(facts.digest === undefined ? {} : { digest: facts.digest }),
    ...(facts.scopeDigest === undefined ? {} : { scopeDigest: facts.scopeDigest }),
    ...(facts.failureClass === undefined ? {} : { failureClass: facts.failureClass }),
    ...(facts.conflictAt === undefined ? {} : { conflictAt: facts.conflictAt }),
    state: 'settled',
    attempt: Math.max(1, facts.attempt),
    since: new Date(run.createdAt).toISOString(),
    verdict: facts.verdict,
    findings: Math.max(0, facts.findings),
    classes: facts.classes.slice(0, MAX_CLASSES),
    settledAt: new Date(facts.settledAt).toISOString(),
    ...stepDiagnostics(stored, definition),
  }
  return rememberReviewIdentity(entry, { stepId: step.id, covered })
}

/**
 * The record files the scan reads: the 1,000 most recently modified of up to
 * 10,000 candidates, so a workspace whose newest settlement sits beyond the
 * first 1,000 traversal entries still reports it.
 */
async function recordFiles(root: string): Promise<string[]> {
  const candidates: Array<{ readonly path: string; readonly at: number }> = []
  const walk = async (directory: string, depth: number): Promise<void> => {
    if (depth > MAX_RECORD_DEPTH || candidates.length >= MAX_RECORD_SCANNED) return
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (candidates.length >= MAX_RECORD_SCANNED) return
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        await walk(path, depth + 1)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const info = await stat(path).catch(() => undefined)
      if (info === undefined) continue
      candidates.push({ path, at: info.mtimeMs })
    }
  }
  await walk(root, 0)
  return candidates
    .sort((left, right) => right.at - left.at)
    .slice(0, MAX_RECORD_FILES)
    .map((candidate) => candidate.path)
}

function recordDefinition(
  definitions: readonly Definition[],
  record: Readonly<Record<string, unknown>>,
): Definition | undefined {
  const names = [nonEmpty(record.definition), nonEmpty(record.rule)].filter(
    (value): value is string => value !== undefined,
  )
  return definitions.find(
    (entry) =>
      names.includes(entry.id) ||
      (entry.settings.gateIdentity !== undefined && names.includes(entry.settings.gateIdentity)),
  )
}

/** Merge the in-memory tail with the durable records: one row per run and unit, newest settlement first. */
export function mergeSettledReviews(
  memory: readonly ReviewSettledEntry[],
  durable: readonly ReviewSettledEntry[],
  cap = MAX_RETAINED_REVIEWS,
): ReviewSettledEntry[] {
  const byUnit = new Map<string, ReviewSettledEntry>()
  const keyOf = (entry: ReviewSettledEntry): string => settledEntryKey(entry)
  for (const entry of [...memory, ...durable]) {
    const prior = byUnit.get(keyOf(entry))
    if (prior === undefined) {
      byUnit.set(keyOf(entry), entry)
      continue
    }
    // The in-memory row wins, but identity fields the durable record knows and
    // the memory copy omitted are preserved: coverage must not lose the digest.
    const merged: ReviewSettledEntry = {
      ...prior,
      ...(prior.digest === undefined && entry.digest !== undefined ? { digest: entry.digest } : {}),
      ...(prior.scopeDigest === undefined && entry.scopeDigest !== undefined
        ? { scopeDigest: entry.scopeDigest }
        : {}),
      ...(prior.failureClass === undefined && entry.failureClass !== undefined
        ? { failureClass: entry.failureClass }
        : {}),
      ...(prior.policyRefusal === undefined && entry.policyRefusal !== undefined
        ? { policyRefusal: entry.policyRefusal }
        : {}),
      ...(prior.reviewMode === undefined && entry.reviewMode !== undefined
        ? { reviewMode: entry.reviewMode }
        : {}),
      ...(prior.fallbackReason === undefined && entry.fallbackReason !== undefined
        ? { fallbackReason: entry.fallbackReason }
        : {}),
      ...(prior.durations === undefined && entry.durations !== undefined
        ? { durations: entry.durations }
        : {}),
    }
    const identity = reviewEntryIdentities.get(prior) ?? reviewEntryIdentities.get(entry)
    if (identity !== undefined) reviewEntryIdentities.set(merged, identity)
    byUnit.set(keyOf(entry), merged)
  }
  return [...byUnit.values()]
    .sort((left, right) => Date.parse(right.settledAt) - Date.parse(left.settledAt))
    .slice(0, cap)
}

/**
 * Retain one settlement in the bounded tail: one row per run id, selected by
 * settlement time, so a review that started early and settled last stays.
 */
export function retainSettledReview(
  previous: readonly ReviewSettledEntry[],
  entry: ReviewSettledEntry,
  cap = MAX_RETAINED_REVIEWS,
): ReviewSettledEntry[] {
  return [entry, ...previous.filter((row) => settledEntryKey(row) !== settledEntryKey(entry))]
    .sort((left, right) => Date.parse(right.settledAt) - Date.parse(left.settledAt))
    .slice(0, cap)
}

/**
 * The host's discard of one run: a fenced or discarded review keeps no stale
 * PASS, while an already published terminal ERROR stays observable.
 */
export function discardSettledReview(
  previous: readonly ReviewSettledEntry[],
  runId: string,
): ReviewSettledEntry[] {
  return previous.filter((row) => row.runId !== runId || row.verdict === 'ERROR')
}

/** The disk read a settled-review cache wraps; it may throw and cache nothing. */
export interface SettledReviewCacheOptions {
  readonly read: (
    workspace: string,
    definitions: readonly Definition[],
  ) => Promise<readonly ReviewSettledEntry[]>
  readonly ttlMs?: number
  readonly now?: () => number
}

/** A briefly cached durable tail that can hide a run as soon as it is discarded. */
export interface SettledReviewCache {
  entriesFor(
    workspace: string,
    definitions: readonly Definition[],
  ): Promise<readonly ReviewSettledEntry[]>
  discard(runId: string): void
}

/**
 * Cache the disk-backed tail for a few seconds, but never serve a run a fence or
 * discard removed: the suppression set is applied to cached rows, a warm cache,
 * and a scan already in flight when the discard lands.
 */
export function createSettledReviewCache(options: SettledReviewCacheOptions): SettledReviewCache {
  const ttlMs = options.ttlMs ?? 5_000
  const now = options.now ?? Date.now
  const cache = new Map<
    string,
    { readonly at: number; readonly entries: readonly ReviewSettledEntry[] }
  >()
  const discarded = new Set<string>()
  const hide = (entries: readonly ReviewSettledEntry[]): readonly ReviewSettledEntry[] =>
    // A published terminal ERROR stays observable even when its run is discarded;
    // only a fenced PASS is suppressed from the feed.
    entries.filter((entry) => !discarded.has(entry.runId) || entry.verdict === 'ERROR')
  return {
    async entriesFor(workspace, definitions) {
      const cached = cache.get(workspace)
      const at = now()
      if (cached !== undefined && at - cached.at < ttlMs) return hide(cached.entries)
      const entries = hide(await options.read(workspace, definitions))
      cache.set(workspace, { at, entries })
      return entries
    },
    discard(runId) {
      discarded.add(runId)
      if (discarded.size > MAX_DISCARDED_REVIEWS) {
        const oldest = discarded.values().next().value
        if (oldest !== undefined) discarded.delete(oldest)
      }
      for (const [workspace, cached] of cache) {
        const entries = cached.entries.filter(
          (entry) => entry.runId !== runId || entry.verdict === 'ERROR',
        )
        if (entries.length !== cached.entries.length)
          cache.set(workspace, { at: cached.at, entries })
      }
    },
  }
}

interface SettledRecordsCoreOptions {
  readonly files?: readonly string[]
  readonly strict?: boolean
  /** The change that must own every strict local record. */
  readonly expectedChange?: string
}

async function settledRecordsCore(
  workspace: string,
  definitions: readonly Definition[],
  authenticatedRun?: AuthenticatedRunReader,
  options: SettledRecordsCoreOptions = {},
): Promise<{
  readonly entries: readonly ReviewSettledEntry[]
  readonly errors: readonly string[]
}> {
  const files =
    options.files ?? (await recordFiles(join(workspace, '.dsh', 'workflows', 'records')))
  const errors: string[] = []
  let produced = 0
  // The record's `time` is the attempt start, but the panel's order is the run
  // start and a record written before `settledAt` existed ranks by the run's
  // latest step event. Both come from the durable, contained run metadata.
  interface RunMeta {
    readonly createdAt?: string
    readonly stepAt?: ReadonlyMap<string, string>
    readonly definitionId?: string
    /** A completed-soft run: its late PASS never becomes history. */
    readonly fenced?: boolean
  }
  const runs = new Map<string, RunMeta | undefined>()
  const loadRun = async (runId: string): Promise<RunMeta | undefined> => {
    if (runs.has(runId)) return runs.get(runId)
    let meta: RunMeta | undefined
    try {
      const read = await readWorkspaceFile(
        workspace,
        `.dsh/workflows/runs/${runId}.json`,
        MAX_REVIEW_RECORD_BYTES,
      )
      if (read !== undefined) {
        const parsed: unknown = JSON.parse(read.text)
        const createdAt =
          isRecord(parsed) &&
          typeof parsed.createdAt === 'number' &&
          Number.isFinite(parsed.createdAt)
            ? new Date(parsed.createdAt).toISOString()
            : undefined
        let latestStepAt: string | undefined
        const stepAt = new Map<string, string>()
        const steps = isRecord(parsed) && Array.isArray(parsed.steps) ? parsed.steps : []
        for (const step of steps) {
          if (!isRecord(step)) continue
          // settleStep stores epoch milliseconds; accept an ISO string too.
          const rawAt = step.at
          const at = canonicalTimestamp(
            typeof rawAt === 'number' && Number.isFinite(rawAt)
              ? new Date(rawAt).toISOString()
              : rawAt,
          )
          if (at === undefined) continue
          const stepId = nonEmpty(step.id)
          if (stepId !== undefined) stepAt.set(stepId, at)
          if (latestStepAt === undefined || at > latestStepAt) latestStepAt = at
        }
        const definitionId =
          isRecord(parsed) && isRecord(parsed.definition)
            ? nonEmpty(parsed.definition.id)
            : undefined
        const fenced =
          isRecord(parsed) && parsed.status === 'completed' && parsed.reason === 'completed-soft'
        if (createdAt !== undefined || latestStepAt !== undefined || fenced) {
          meta = {
            ...(createdAt === undefined ? {} : { createdAt }),
            ...(latestStepAt === undefined ? {} : { latestStepAt }),
            ...(stepAt.size === 0 ? {} : { stepAt }),
            ...(definitionId === undefined ? {} : { definitionId }),
            ...(fenced ? { fenced: true } : {}),
          }
        }
      }
    } catch {
      // A missing or refused run file keeps the record's own timestamp.
    }
    runs.set(runId, meta)
    return meta
  }
  const entries: ReviewSettledEntry[] = []
  for (const file of files) {
    // One malformed record never fails the scan or hides the valid history.
    try {
      const relativePath = relative(workspace, file).replaceAll('\\', '/')
      const read = await readWorkspaceFile(workspace, relativePath, MAX_REVIEW_RECORD_BYTES)
      if (read === undefined) {
        if (options.strict) errors.push(`the local review record "${relativePath}" is unreadable`)
        continue
      }
      const raw: unknown = JSON.parse(read.text)
      if (options.strict) {
        if (!isRecord(raw)) {
          errors.push(`the local review record "${relativePath}" is not a JSON object`)
          continue
        }
        const invalid = localRecordError(raw)
        if (invalid !== undefined) {
          errors.push(`the local review record "${relativePath}" is invalid: ${invalid}`)
          continue
        }
        if (options.expectedChange !== undefined && raw.change !== options.expectedChange) {
          errors.push(`the local review record "${relativePath}" belongs to another change`)
          continue
        }
        if (raw.scope !== 'task') {
          errors.push(`the local review record "${relativePath}" is not a task-scoped review`)
          continue
        }
      }
      if (!isRecord(raw)) continue
      const verdict = raw.verdict
      if (verdict !== 'PASS' && verdict !== 'FINDINGS' && verdict !== 'ERROR') continue
      const change = nonEmpty(raw.change)
      // A supplied settledAt must itself be canonical; the attempt start is only
      // a fallback when the field is absent.
      if (raw.settledAt !== undefined && canonicalTimestamp(raw.settledAt) === undefined) {
        continue
      }
      const settledAt = canonicalTimestamp(raw.settledAt) ?? canonicalTimestamp(raw.time)
      // Only the producer's canonical ISO timestamp is an identity: Date.parse
      // also accepts dates with arbitrary parenthesized text, which could carry
      // a workspace path into the response.
      if (change === undefined || !CHANGE_NAME.test(change) || settledAt === undefined) {
        continue
      }
      // A supplied definition must be a producer id; the legacy rule fallback
      // applies only when the field is absent.
      if (
        raw.definition !== undefined &&
        (typeof raw.definition !== 'string' || raw.definition.trim() === '')
      ) {
        continue
      }
      const key = nonEmpty(raw.definition) ?? nonEmpty(raw.rule) ?? 'review'
      if (!DEFINITION_ID.test(key)) continue
      if (
        raw.session !== undefined &&
        (typeof raw.session !== 'string' || raw.session.trim() === '')
      ) {
        continue
      }
      const session = nonEmpty(raw.session) ?? ''
      if (session !== '' && !SESSION_ID.test(session)) continue
      const scope = raw.scope === 'task' ? 'task' : 'whole'
      // A supplied task id is an identity: only the producer's 16-hex hash is
      // valid, and a supplied malformed value is never omitted like an absent one.
      const suppliedTaskId = raw.taskId
      if (
        suppliedTaskId !== undefined &&
        (typeof suppliedTaskId !== 'string' || !/^[0-9a-f]{16}$/u.test(suppliedTaskId))
      ) {
        continue
      }
      const taskId =
        typeof suppliedTaskId === 'string' && /^[0-9a-f]{16}$/u.test(suppliedTaskId)
          ? suppliedTaskId
          : undefined
      const section = nonEmpty(raw.section)
      const phase = nonEmpty(raw.phase)
      if (raw.runId !== undefined && typeof raw.runId !== 'string') continue
      // An explicitly supplied blank id is invalid, not an omitted field: the
      // synthetic fallback applies only when the record has no runId.
      if (raw.runId !== undefined && nonEmpty(raw.runId) === undefined) continue
      const suppliedRunId = nonEmpty(raw.runId)
      // A supplied run id must be the producer's own format; the synthetic
      // fallback exists only when the record omits the field.
      if (suppliedRunId !== undefined && !RUN_ID.test(suppliedRunId)) continue
      const meta = suppliedRunId === undefined ? undefined : await loadRun(suppliedRunId)
      // A completed-soft run's late PASS never becomes history, even after
      // restart when the in-memory discard filter is gone.
      if (meta?.fenced === true && verdict === 'PASS') continue
      const runId =
        suppliedRunId ?? `record:${key}:${change}:${phase ?? ''}:${taskId ?? section ?? ''}`
      if (!validReviewIdentity(runId)) continue
      const definition = recordDefinition(definitions, raw)
      const unit = scope === 'task' ? 'tasks' : phase === 'integration' ? 'integration' : 'spec'
      // A legacy record ranks by its own review step's completion, not the run's
      // latest step: a later phase must not advance an earlier settlement. The
      // producing workflow may differ from the record's store (change-intake
      // writes the spec-review store), so prefer the run's own definition.
      const producer = definitions.find((entry) => entry.id === meta?.definitionId)
      const producerDefinition = producer ?? definition
      const reviewSteps =
        producerDefinition?.steps.filter((entry) => entry.executor === 'review') ?? []
      let matchingStep: Step | undefined
      if (producerDefinition !== undefined) {
        try {
          matchingStep = reviewSteps.find(
            (entry) =>
              unitOf(entry) === unit &&
              reviewStoreOf(producerDefinition, entry) === key &&
              (phase === undefined ||
                reviewPhase(entry.review?.scope ?? 'whole', entry.review?.phase) === phase),
          )
        } catch {
          // Legacy partial definitions may omit settings/evidence.
          matchingStep = undefined
        }
      }
      const reviewStep = matchingStep ?? reviewSteps.find((entry) => unitOf(entry) === unit)
      const stepAt = reviewStep === undefined ? undefined : meta?.stepAt?.get(reviewStep.id)
      const settledAtFinal = canonicalTimestamp(raw.settledAt) ?? stepAt ?? settledAt
      const label = nonEmpty(raw.sectionTitle) ?? taskId
      const unitKey =
        section !== undefined
          ? `section:${sectionRecordId(section)}`
          : taskId !== undefined
            ? `task:${taskId}`
            : undefined
      const findings = Array.isArray(raw.findings) ? raw.findings : []
      // A finding that is not an object would throw the class summary; the
      // whole record is malformed rather than a partial row.
      if (!findings.every(isRecord)) continue
      const attempt = typeof raw.attempts === 'number' && raw.attempts >= 1 ? raw.attempts : 1
      // Identity fields are disk-derived: only the published task-id and digest
      // shapes reach the feed, so a malformed record cannot leak other text.
      const coveredIds = coveredIdsOf(raw).filter((id) => /^[0-9a-f]{16}$/u.test(id))
      const digestText = nonEmpty(raw.digest)
      const digest =
        digestText !== undefined && /^[0-9a-f]{64}$/u.test(digestText) ? digestText : undefined
      const scopeText = nonEmpty(raw.scopeDigest)
      const scopeDigest =
        scopeText !== undefined && /^[0-9a-f]{64}$/u.test(scopeText) ? scopeText : undefined
      const rawResolution = isRecord(raw.resolutionRevision) ? raw.resolutionRevision : undefined
      const rawConflict =
        rawResolution !== undefined && isRecord(rawResolution.conflictAt)
          ? rawResolution.conflictAt
          : undefined
      const conflictAt =
        rawConflict !== undefined &&
        typeof rawConflict.baseHead === 'string' &&
        /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(rawConflict.baseHead) &&
        typeof rawConflict.branchHead === 'string' &&
        /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(rawConflict.branchHead)
          ? { baseHead: rawConflict.baseHead, branchHead: rawConflict.branchHead }
          : undefined
      // Only published failure classes cross the wire: a malformed record must
      // not smuggle an arbitrary string (a path, for example) into the feed.
      const publishedFailureClasses = new Set([
        'child-limit',
        'config',
        'discarded-input',
        'invalid-output',
        'permission',
        'provider-not-started',
        'queue-full',
        'queue-internal-error',
        'queue-timeout',
        'reviewed-inputs-changed',
        'timeout',
        'unknown',
      ])
      const failureText = nonEmpty(raw.failureClass)
      const failureClass =
        failureText !== undefined && publishedFailureClasses.has(failureText)
          ? failureText
          : undefined
      const diagnostics =
        suppliedRunId === undefined || authenticatedRun === undefined
          ? {}
          : await verifiedDiagnostics(
              workspace,
              rememberReviewIdentity(
                {
                  runId: suppliedRunId,
                  session,
                  change,
                  definition: producer?.id ?? key,
                  store: key,
                  unit,
                  ...(unitKey === undefined ? {} : { unitKey }),
                },
                {
                  ...(matchingStep === undefined ? {} : { stepId: matchingStep.id }),
                  covered: coveredIds,
                },
              ),
              definitions,
              authenticatedRun,
            )
      const entry: ReviewSettledEntry = {
        session,
        runId,
        change,
        definition: producer?.id ?? key,
        store: key,
        unit,
        ...(unitKey === undefined ? {} : { unitKey }),
        ...(label === undefined ? {} : { label }),
        ...(coveredIds.length === 0 ? {} : { covered: coveredIds }),
        ...(digest === undefined ? {} : { digest }),
        ...(scopeDigest === undefined ? {} : { scopeDigest }),
        ...(conflictAt === undefined ? {} : { conflictAt }),
        ...(failureClass === undefined ? {} : { failureClass }),
        ...(isCyberPolicyRecord(raw) ? { policyRefusal: true as const } : {}),
        title: producer?.name ?? definition?.name ?? key,
        state: 'settled',
        attempt,
        since: meta?.createdAt ?? settledAtFinal,
        verdict,
        findings: findings.length,
        classes: concentratedFindingClasses(findings as readonly { class?: unknown }[]).classes,
        settledAt: settledAtFinal,
        ...diagnostics,
      }
      if (matchingStep !== undefined) {
        rememberReviewIdentity(entry, { stepId: matchingStep.id, covered: coveredIds })
      }
      entries.push(entry)
      produced += 1
    } catch (error) {
      if (options.strict) {
        errors.push(
          `the local review record "${relative(workspace, file)}" is unreadable: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }
  }
  if (options.strict && produced < files.length && errors.length === 0) {
    errors.push('a local task or section review record is malformed')
  }
  const seen = new Set<string>()
  const retained = entries
    .sort((left, right) => Date.parse(right.settledAt) - Date.parse(left.settledAt))
    .filter((entry) => {
      const key = settledEntryKey(entry)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  return { entries: retained, errors }
}

/**
 * The durable settled tail: terminal review records under
 * `.dsh/workflows/records/**`, selected by settlement time, deduplicated by run
 * id plus unit and bounded to MAX_RETAINED_REVIEWS. The read is tolerant and stays inside
 * the workspace; a malformed, linked, or above-the-publisher-bound record is
 * skipped, and a disk-derived identity that looks like a path is never returned.
 */
export async function settledFromRecords(
  workspace: string,
  definitions: readonly Definition[],
  authenticatedRun?: AuthenticatedRunReader,
): Promise<ReviewSettledEntry[]> {
  const result = await settledRecordsCore(workspace, definitions, authenticatedRun)
  return result.entries.slice(0, MAX_RETAINED_REVIEWS)
}

async function changeRecordFiles(
  directory: string,
  files: string[],
  depth: number,
): Promise<string | undefined> {
  if (depth > 4 || files.length >= 5000) return undefined
  let entries: Dirent[]
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    // Only a confirmed missing directory is an empty store; any other read
    // failure leaves settlements unverifiable instead of looking approved.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    return (error as NodeJS.ErrnoException).code ?? 'unreadable'
  }
  for (const entry of entries) {
    if (files.length >= 5000) return undefined
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      const failure = await changeRecordFiles(path, files, depth + 1)
      if (failure !== undefined) return failure
      continue
    }
    if (entry.isFile() && entry.name.endsWith('.json')) files.push(path)
  }
  return undefined
}

export type ChangeSettledReviews =
  | { readonly ok: true; readonly entries: readonly ReviewSettledEntry[] }
  | { readonly ok: false; readonly reason: string }

/**
 * The current task and section settlements of one change, read from its own
 * record directories without the panel's history limit. An existing unreadable
 * or malformed record is a read failure, never a missing settlement.
 */
export async function settledReviewsForChange(
  workspace: string,
  change: string,
  definitions: readonly Definition[],
  authenticatedRun?: AuthenticatedRunReader,
): Promise<ChangeSettledReviews> {
  if (!CHANGE_NAME.test(change)) {
    return { ok: false, reason: `"${change.slice(0, 60)}" is not a valid change name` }
  }
  const stores = new Set<string>(['task-review'])
  for (const definition of definitions) {
    for (const step of definition.steps) {
      if (step.executor !== 'review' || step.review?.scope !== 'task') continue
      try {
        stores.add(reviewStoreOf(definition, step))
      } catch {
        // A partial legacy definition carries no store key.
      }
    }
  }
  const files: string[] = []
  for (const store of stores) {
    const failure = await changeRecordFiles(
      join(workspace, '.dsh', 'workflows', 'records', store, change),
      files,
      0,
    )
    if (failure !== undefined) {
      return {
        ok: false,
        reason: `the local review records for "${change}" could not be read (${failure})`,
      }
    }
  }
  const result = await settledRecordsCore(workspace, definitions, authenticatedRun, {
    files,
    strict: true,
    expectedChange: change,
  })
  if (result.errors.length > 0) {
    return { ok: false, reason: result.errors[0] ?? 'a local review record is unreadable' }
  }
  return {
    ok: true,
    entries: result.entries.filter((entry) => entry.change === change && entry.unit === 'tasks'),
  }
}
