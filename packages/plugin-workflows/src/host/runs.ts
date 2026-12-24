import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { acquireFileLock } from './admission-lock.js'
import { isInside } from './fs-change.js'
import type { HostAuth } from './host-auth.js'
import type { PolicyRefusalEvidence } from './review-policy.js'

/**
 * Durable workflow obligation runs. A run is one JSON file under
 * `.dsh/workflows/runs/`; every transition replaces the file atomically so a
 * crash leaves the previous readable state, never a torn one. An authoritative
 * run carries a host HMAC signature over its persisted state; an unsigned or
 * modified file is refused for resume, gate admission, and receipt issuance.
 */

export const RUN_VERSION = 1

/** Domain separation for a run signature. */
const RUN_DOMAIN = 'workflows/run/v1'

export const RUN_STATUSES = [
  'running',
  'blocked',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
] as const
export type RunStatus = (typeof RUN_STATUSES)[number]

export const STEP_STATES = ['open', 'done', 'blocked', 'failed', 'cancelled'] as const
export type StepState = (typeof STEP_STATES)[number]

/** The review input modes; preparation records the one it selected. */
export const REVIEW_MODES = ['snapshot', 'live'] as const
export type ReviewMode = (typeof REVIEW_MODES)[number]

/**
 * The bounded review-cycle boundaries. Each value is the epoch millisecond at
 * the named event; an event the engine never observed stays absent.
 */
export const REVIEW_PHASE_KEYS = [
  'requestedAt',
  'admittedAt',
  'snapshotPreparedAt',
  'activationAt',
  'verdictAt',
  'coverageAt',
  'settledAt',
] as const
export type ReviewPhaseKey = (typeof REVIEW_PHASE_KEYS)[number]
export type ReviewPhases = { readonly [key in ReviewPhaseKey]?: number }

/** Keep only finite, non-negative phase timestamps; drop an unusable object. */
export function reviewPhasesOf(value: unknown): ReviewPhases | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const phases: { -readonly [key in ReviewPhaseKey]?: number } = {}
  for (const key of REVIEW_PHASE_KEYS) {
    const at = record[key]
    if (typeof at === 'number' && Number.isFinite(at) && at >= 0) phases[key] = at
  }
  return Object.keys(phases).length === 0 ? undefined : phases
}

/**
 * Merge one observed boundary into a review step. A cycle-level event that was
 * already observed keeps its time, so a repeated settlement, a recovery, or a
 * stale write cannot replace it; a replacement attempt clears its own facts.
 */
export function stampReviewPhase(
  run: WorkflowRun,
  stepId: string,
  patch: ReviewPhases,
): WorkflowRun {
  return {
    ...run,
    steps: run.steps.map((step) =>
      // An observed event keeps its time; only a cleared replacement attempt
      // can observe the key again.
      step.id === stepId ? { ...step, phases: { ...patch, ...step.phases } } : step,
    ),
  }
}

/**
 * Merge a run write's phase facts with the durable ones. A cycle-level or
 * settlement event keeps its established time; the attempt-scoped preparation
 * and activation belong to the later preparation, so an older snapshot's
 * activation never attaches to a replacement attempt.
 */
export function mergeReviewPhases(
  stored: ReviewPhases | undefined,
  incoming: ReviewPhases | undefined,
): ReviewPhases | undefined {
  if (stored === undefined) return incoming
  if (incoming === undefined) return stored
  const merged: { -readonly [key in ReviewPhaseKey]?: number } = { ...incoming, ...stored }
  const storedPreparation = stored.snapshotPreparedAt
  const incomingPreparation = incoming.snapshotPreparedAt
  if (storedPreparation !== undefined && (incomingPreparation ?? -1) <= storedPreparation) {
    merged.snapshotPreparedAt = storedPreparation
    if (stored.activationAt === undefined) delete merged.activationAt
  } else if (incomingPreparation !== undefined) {
    merged.snapshotPreparedAt = incomingPreparation
    if (incoming.activationAt === undefined) delete merged.activationAt
    else merged.activationAt = incoming.activationAt
  }
  return Object.keys(merged).length === 0 ? undefined : merged
}

/** The review-cycle intervals the read boundary derives from the boundaries. */
export const REVIEW_INTERVALS = [
  'admission',
  'snapshotPreparation',
  'providerActivation',
  'reviewerExecution',
  'verdictToCoverage',
  'coverageToSettlement',
  'postVerdictCompletion',
  'totalCycle',
] as const
export type ReviewInterval = (typeof REVIEW_INTERVALS)[number]
export type ReviewDurations = { readonly [key in ReviewInterval]?: number }

/**
 * Derive measured intervals from the recorded boundaries. Only present, finite,
 * ordered endpoints produce an interval; equal timestamps are a measured zero,
 * and anything missing or out of order stays unknown.
 */
export function reviewDurations(phases: ReviewPhases | undefined): ReviewDurations {
  const durations: { -readonly [key in ReviewInterval]?: number } = {}
  const between = (from: number | undefined, to: number | undefined): number | undefined =>
    from === undefined || to === undefined || !Number.isFinite(from) || !Number.isFinite(to)
      ? undefined
      : to >= from
        ? to - from
        : undefined
  const intervals: ReadonlyArray<[ReviewInterval, number | undefined, number | undefined]> = [
    ['admission', phases?.requestedAt, phases?.admittedAt],
    ['snapshotPreparation', phases?.admittedAt, phases?.snapshotPreparedAt],
    ['providerActivation', phases?.snapshotPreparedAt, phases?.activationAt],
    ['reviewerExecution', phases?.activationAt, phases?.verdictAt],
    ['verdictToCoverage', phases?.verdictAt, phases?.coverageAt],
    ['coverageToSettlement', phases?.coverageAt, phases?.settledAt],
    ['postVerdictCompletion', phases?.verdictAt, phases?.settledAt],
    ['totalCycle', phases?.requestedAt, phases?.settledAt],
  ]
  for (const [name, from, to] of intervals) {
    const measured = between(from, to)
    if (measured !== undefined) durations[name] = measured
  }
  return durations
}

/** A read-only interval value: a measured millisecond count or unknown. */
export type ReviewDurationValue = number | 'unknown'
export type ReviewDurationsView = { readonly [key in ReviewInterval]?: ReviewDurationValue }

/**
 * The bounded read-boundary projection of every applicable interval. Missing,
 * non-finite, or out-of-order endpoints stay `unknown`; equal observed
 * endpoints are a measured zero. A review without a coverage obligation has no
 * coverage measurements.
 */
export function reviewDurationsView(
  phases: ReviewPhases | undefined,
  coverageObligation: boolean,
): ReviewDurationsView {
  const measured = reviewDurations(phases)
  const view: { -readonly [key in ReviewInterval]?: ReviewDurationValue } = {}
  for (const interval of REVIEW_INTERVALS) {
    if (
      !coverageObligation &&
      (interval === 'verdictToCoverage' || interval === 'coverageToSettlement')
    ) {
      continue
    }
    view[interval] = measured[interval] ?? 'unknown'
  }
  return view
}

/**
 * Drop a replaced attempt's own facts. The cycle-level request and admission
 * stay, and a later confirmed activation stamps the replacement attempt.
 */
export function resetReviewAttemptPhases(run: WorkflowRun, stepId: string): WorkflowRun {
  return {
    ...run,
    steps: run.steps.map((step) => {
      if (step.id !== stepId || step.phases === undefined) return step
      const { snapshotPreparedAt: _prepared, activationAt: _activation, ...rest } = step.phases
      const { phases: _old, ...bare } = step
      return Object.keys(rest).length === 0 ? bare : { ...bare, phases: rest }
    }),
  }
}

/** Drop a superseded attempt's confirmed activation, keeping its preparation. */
export function resetReviewActivation(run: WorkflowRun, stepId: string): WorkflowRun {
  return {
    ...run,
    steps: run.steps.map((step) => {
      if (step.id !== stepId || step.phases?.activationAt === undefined) return step
      const { activationAt: _activation, ...rest } = step.phases
      const { phases: _old, ...bare } = step
      return Object.keys(rest).length === 0 ? bare : { ...bare, phases: rest }
    }),
  }
}

/** Drop the terminal review outcomes that a reopened step no longer proves. */
export function clearReviewOutcomePhases(
  phases: ReviewPhases | undefined,
): ReviewPhases | undefined {
  if (phases === undefined) return undefined
  const { verdictAt: _verdict, coverageAt: _coverage, settledAt: _settled, ...rest } = phases
  return Object.keys(rest).length === 0 ? undefined : rest
}

/** Clear terminal review outcome phases on one reopened review step. */
export function resetReviewOutcomePhases(run: WorkflowRun, stepId: string): WorkflowRun {
  return {
    ...run,
    steps: run.steps.map((step) => {
      if (step.id !== stepId) return step
      const phases = clearReviewOutcomePhases(step.phases)
      if (phases === step.phases) return step
      const { phases: _old, ...bare } = step
      return phases === undefined ? bare : { ...bare, phases }
    }),
  }
}

/** What satisfied one step. */
export interface RunEvidence {
  readonly kind: string
  /** The workspace-relative path, call id, or record the evidence names. */
  readonly ref?: string
  readonly path?: string
  readonly detail?: string
  readonly digest?: string
  readonly answer?: string
  readonly callId?: string
  readonly bytes?: number
  readonly at?: number
  /** The plain non-zero shell exit the host confirmed for a failed dispatch. */
  readonly exitCode?: number
  /** The schema-validated child result a subagent step settled on. */
  readonly result?: unknown
}

export interface RunStep {
  readonly id: string
  readonly state: StepState
  readonly requestedAt?: number
  readonly at?: number
  /** Dispatch refusals before start; the engine's own retry bound reads it. */
  readonly attempts?: number
  /** Turn-close steers for this step, the close gate's own per-turn count. */
  readonly steers?: number
  /** The turn in which this step was last steered, so one turn steers once. */
  readonly lastTurn?: number
  readonly evidence?: RunEvidence
  readonly reason?: string
  /** The review input mode the attempt's preparation selected; absent until then. */
  readonly reviewMode?: ReviewMode
  /**
   * A bounded snapshot-fallback cause kept across settlement: one of
   * `SNAPSHOT_FALLBACK_CATEGORIES` for new writes, while an older signed run
   * may still carry its legacy free-form text.
   */
  readonly fallbackReason?: string
  /** The bounded review-cycle boundaries observed for this review step. */
  readonly phases?: ReviewPhases
  /** The producer-owned failure class of a blocked or failed step. */
  readonly failureClass?: string
  /** Confirmed CYBER_POLICY refusal kept on a failed exceptional round. */
  readonly policyRefusal?: PolicyRefusalEvidence
  /** The structured review settlement this step was last written from. */
  readonly settlement?: StepSettlement
  /** The per-run frozen review evidence, preserved when a later review replaces the record. */
  readonly reviewEvidence?: {
    readonly workspace?: string
    readonly reviewedWorktree?: string
    readonly reviewedRevision?: string
    readonly headingOrdinal?: number
    readonly reviewedTasks?: readonly {
      readonly id: string
      readonly number: string
      readonly text: string
    }[]
    readonly reviewedHead?: string
    readonly scopeDigest?: string
    readonly worktreeDigest?: string
  }
}

/** The review verdict/findings identity of a settlement, free of rendered text. */
export interface StepSettlement {
  readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR'
  readonly findings: number
  /** The normalized repeated-class line, or the empty string when none repeat. */
  readonly classes: string
}

/**
 * The producer-owned failure vocabulary. The editor renders the stored value
 * verbatim and never derives a class from a message; executors and gates embed
 * their structured reason in the message, so a known reason token wins before
 * the fallback wording checks.
 */
const FAILURE_CLASSES = [
  'missing-file',
  'record-mismatch',
  'no-answer',
  'no-call',
  'invalid-result',
  'rejected-answer',
  'check-failed',
] as const

export function classifyFailure(reason: string | undefined): string {
  const raw = (reason ?? '').toLowerCase()
  // A parenthesized detail is context, not the cause; classify the leading
  // reason so a detail token cannot override the actual failure class.
  const text = raw.includes(' (') ? raw.slice(0, raw.indexOf(' (')) : raw
  for (const failureClass of FAILURE_CLASSES) {
    if (text.includes(failureClass)) return failureClass
  }
  if (/missing-file|does not exist|not found|enoent/u.test(text)) return 'missing-file'
  if (/not one of|rejected|not accepted|does not match/u.test(text)) return 'rejected-answer'
  // A missing call's detail may mention a recorded call; classify it first.
  if (/no call|not observed|no evidence|not recorded/u.test(text)) return 'no-call'
  if (/digest|hash|signature|tampered|record[- ]?mismatch/u.test(text)) return 'record-mismatch'
  if (/answer|question/u.test(text)) return 'no-answer'
  if (/schema|invalid|result/u.test(text)) return 'invalid-result'
  return 'check-failed'
}

/** A visible refusal or bypass; never a pass. */
export interface RunViolation {
  readonly stepId?: string
  readonly at: number
  readonly reason: string
}

/** The definition identity a run records at creation; copied, never looked up. */
export interface RunDefinitionRef {
  readonly id: string
  readonly name: string
  readonly version: number
}

export interface WorkflowRun {
  /** The branch or loop successor selected by the last executed edge. */
  readonly nextStep?: string
  /** The ordered selected path from the last executed edge. */
  readonly branchPath?: readonly string[]
  readonly v: typeof RUN_VERSION
  readonly id: string
  /** The definition identity in effect when the run started. */
  readonly definition: RunDefinitionRef
  readonly trigger: string
  readonly session: string
  readonly workspaceKey: string
  readonly status: RunStatus
  readonly createdAt: number
  readonly updatedAt: number
  /** A bounded explanation for an interrupted or blocked run. */
  readonly reason?: string
  /** Turn-close refusals since the last visible violation. */
  readonly turnBlocks?: number
  readonly context: Readonly<Record<string, unknown>>
  readonly steps: readonly RunStep[]
  readonly violations: readonly RunViolation[]
  /** The trigger identity that produced this run, for dedupe after reload. */
  readonly dedupeKey?: string
  /**
   * Every trigger identity a resumed run has accepted: the scalar `dedupeKey`
   * plus each later resume's key. Seeded and released as one set.
   */
  readonly triggerKeys?: readonly string[]
  /**
   * The stable review key captured at start, outside the bounded context whose
   * truncation could drop it. A resume only matches this captured key.
   */
  readonly reviewKey?: string
  /** The review rule and store captured at start, outside the bounded context. */
  readonly reviewRule?: string
  readonly reviewStore?: string
  /** The turn whose maxBlocks budget the current turnBlocks count belongs to. */
  readonly turnBlocksTurn?: number
}

/** The persisted file shape; the signature covers every other field. */
interface StoredRun extends WorkflowRun {
  readonly signature: string
}

/** The run directory for one workspace. */
export function runsDirectory(workspace: string): string {
  return join(workspace, '.dsh', 'workflows', 'runs')
}

/** The run file for one id. */
export function runPath(workspace: string, id: string): string {
  return join(runsDirectory(workspace), `${id}.json`)
}

/** The producer's durable run id: `run-<base36 time>-<8 hex>`. */
export const RUN_ID = /^run-[0-9a-z]+-[0-9a-f]{8}$/u

/** A fresh stable run id. */
export function newRunId(now = Date.now()): string {
  return `run-${now.toString(36)}-${randomBytes(4).toString('hex')}`
}

export interface CreateRunInput {
  readonly definition: string | RunDefinitionRef
  /** Legacy input fields, normalized into `definition` before persistence. */
  readonly definitionName?: string
  readonly definitionVersion?: number
  readonly trigger: string
  readonly session: string
  readonly workspace: string
  readonly context?: Readonly<Record<string, unknown>>
  readonly steps: readonly string[]
  readonly now?: number
  readonly id?: string
  readonly dedupeKey?: string
  readonly triggerKeys?: readonly string[]
  readonly reviewKey?: string
  readonly reviewRule?: string
  readonly reviewStore?: string
}

/** Normalize an input or stored definition identity to the persisted object. */
export function definitionRefOf(
  definition: unknown,
  legacyName?: unknown,
  legacyVersion?: unknown,
): RunDefinitionRef {
  if (typeof definition === 'string') {
    return {
      id: definition,
      name: typeof legacyName === 'string' && legacyName !== '' ? legacyName : definition,
      version: typeof legacyVersion === 'number' ? legacyVersion : 0,
    }
  }
  if (typeof definition === 'object' && definition !== null) {
    const record = definition as Record<string, unknown>
    if (typeof record.id === 'string') {
      return {
        id: record.id,
        name: typeof record.name === 'string' && record.name !== '' ? record.name : record.id,
        version: typeof record.version === 'number' ? record.version : 0,
      }
    }
  }
  return { id: 'workflow', name: 'workflow', version: 0 }
}

/** Build a new running run with every step open. */
export function createRun(input: CreateRunInput): WorkflowRun {
  const at = input.now ?? Date.now()
  return {
    v: RUN_VERSION,
    id: input.id ?? newRunId(at),
    definition: definitionRefOf(input.definition, input.definitionName, input.definitionVersion),
    trigger: input.trigger,
    session: input.session,
    workspaceKey: input.workspace,
    status: 'running',
    createdAt: at,
    updatedAt: at,
    context: boundContext(input.context ?? {}),
    steps: input.steps.map((id) => ({ id, state: 'open' })),
    violations: [],
    ...(input.dedupeKey === undefined ? {} : { dedupeKey: input.dedupeKey }),
    ...(input.triggerKeys === undefined ? {} : { triggerKeys: input.triggerKeys }),
    ...(input.reviewKey === undefined ? {} : { reviewKey: input.reviewKey }),
    ...(input.reviewRule === undefined ? {} : { reviewRule: input.reviewRule }),
    ...(input.reviewStore === undefined ? {} : { reviewStore: input.reviewStore }),
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Bumped by every durable write or removal, per workspace store root. */
const storeWrites = new Map<string, number>()

/**
 * The workspace's run-store revision. A snapshot read at one revision stays
 * exact until the next write there, so a caller may reuse it across events
 * instead of re-reading and re-verifying every stored run.
 */
export function runStoreRevision(workspace: string): number {
  return storeWrites.get(workspaceStoreKey(workspace)) ?? 0
}

function noteStoreWrite(workspace: string): void {
  const key = workspaceStoreKey(workspace)
  storeWrites.set(key, (storeWrites.get(key) ?? 0) + 1)
}

/** Persist one run atomically and sign its authoritative state. */
export interface WriteRunOptions {
  readonly renameSync?: typeof renameSync
}

export function writeRunSync(
  workspace: string,
  run: WorkflowRun,
  auth: HostAuth,
  options: WriteRunOptions & { cancelled?: () => boolean } = {},
): void {
  const directory = runsDirectory(workspace)
  mkdirSync(directory, { recursive: true })
  if (!isInside(realpathSync(workspace), realpathSync(directory))) {
    throw new Error('run refused: the runs directory escapes the workspace')
  }
  const stored: StoredRun = {
    ...run,
    signature: auth.sign(RUN_DOMAIN, run),
  }
  const target = runPath(workspace, run.id)
  const temporary = `${target}.${String(process.pid)}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(temporary, `${JSON.stringify(stored, null, 2)}\n`, 'utf8')
  if (options.cancelled?.() === true) {
    unlinkSync(temporary)
    return
  }
  try {
    ;(options.renameSync ?? renameSync)(temporary, target)
    noteStoreWrite(workspace)
  } catch (error) {
    try {
      unlinkSync(temporary)
    } catch {
      // The temporary file is best-effort cleanup.
    }
    throw error
  }
}

export interface WriteRunAsyncOptions {
  readonly rename?: typeof rename
  /** Checked immediately before the run file is published. */
  readonly cancelled?: () => boolean
}

/** Windows reports a reader holding the target as one of these transient codes. */
const REPLACE_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const REPLACE_ATTEMPTS = 8

/**
 * Replace one run file atomically. On Windows a concurrent reader can hold the
 * destination, so a replace fails transiently with EPERM/EBUSY/EACCES; retry
 * the same prepared temp file with a short jittered backoff instead of failing
 * the whole transition. Every attempt rechecks cancellation, the reader never
 * sees a torn file, and a persistent block still throws the original error
 * after the bounded budget (about 250 ms worst case).
 */
async function renameRunFile(
  renameFile: typeof rename,
  from: string,
  to: string,
  cancelled: () => boolean,
): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    if (cancelled()) return false
    try {
      await renameFile(from, to)
      return true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (
        process.platform !== 'win32' ||
        code === undefined ||
        !REPLACE_RETRY_CODES.has(code) ||
        attempt >= REPLACE_ATTEMPTS - 1
      ) {
        throw error
      }
      const ceiling = Math.min(64, 4 * 2 ** attempt)
      await delay(Math.ceil(ceiling * (0.5 + Math.random() * 0.5)))
    }
  }
}

export async function writeRun(
  workspace: string,
  run: WorkflowRun,
  auth: HostAuth,
  options: WriteRunAsyncOptions = {},
): Promise<boolean> {
  const directory = runsDirectory(workspace)
  await mkdir(directory, { recursive: true })
  if (!isInside(await realpath(workspace), await realpath(directory))) {
    throw new Error('run refused: the runs directory escapes the workspace')
  }
  const stored: StoredRun = {
    ...run,
    signature: auth.sign(RUN_DOMAIN, run),
  }
  const target = runPath(workspace, run.id)
  const temporary = `${target}.${String(process.pid)}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(temporary, `${JSON.stringify(stored, null, 2)}\n`, 'utf8')
  // The stop can land during directory preparation or the temp write: never
  // publish the run file after it.
  if (options.cancelled?.() === true) {
    await unlink(temporary).catch(() => undefined)
    return false
  }
  try {
    const published = await renameRunFile(
      options.rename ?? rename,
      temporary,
      target,
      () => options.cancelled?.() === true,
    )
    if (!published) {
      await unlink(temporary).catch(() => undefined)
      return false
    }
    noteStoreWrite(workspace)
    return true
  } catch (error) {
    await unlink(temporary).catch(() => undefined)
    throw error
  }
}

interface ParsedRun {
  /** The record exactly as written, for signature verification of legacy files. */
  readonly raw: Record<string, unknown>
  readonly run: WorkflowRun
  readonly signature: unknown
}

/**
 * Read one stored record. Legacy files wrote `definition` as an id string plus
 * separate name/version fields; the record is normalized on read so every
 * consumer sees the structured identity, while the raw shape still verifies.
 */
function normalizeStoredRun(record: Record<string, unknown>): WorkflowRun | undefined {
  const definition = record.definition
  const legacy = typeof definition === 'string'
  if (!legacy && !(typeof definition === 'object' && definition !== null)) return undefined
  const { definitionName, definitionVersion, ...rest } = record
  // A bounded phase object is the only accepted shape; a malformed one is
  // dropped so no reader can project an arbitrary value as a measurement.
  const steps = Array.isArray(rest.steps)
    ? rest.steps.map((step) => {
        if (typeof step !== 'object' || step === null) return step
        const { phases: raw, ...base } = step as Record<string, unknown>
        const phases = reviewPhasesOf(raw)
        return phases === undefined ? base : { ...base, phases }
      })
    : rest.steps
  return {
    ...rest,
    steps,
    definition: definitionRefOf(definition, definitionName, definitionVersion),
  } as unknown as WorkflowRun
}

function parseStored(value: unknown): ParsedRun | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const { signature, ...rest } = record
  if (
    rest.v !== RUN_VERSION ||
    typeof rest.id !== 'string' ||
    !Array.isArray(rest.steps) ||
    (typeof rest.definition !== 'string' &&
      !(
        typeof rest.definition === 'object' &&
        rest.definition !== null &&
        typeof (rest.definition as Record<string, unknown>).id === 'string'
      )) ||
    typeof rest.status !== 'string' ||
    !RUN_STATUSES.includes(rest.status as RunStatus)
  ) {
    return undefined
  }
  const run = normalizeStoredRun(rest)
  return run === undefined ? undefined : { raw: rest, run, signature }
}

/**
 * Read and authenticate one run. An unsigned, modified, or forged file reads as
 * absent: no caller may resume, admit, or issue a receipt from it.
 */
/** The one key two spellings of one workspace share. */
export function workspaceStoreKey(value: string): string {
  const normalized = value.replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** Compare the run's bound workspace with the workspace asking for it. */
export function sameWorkspace(left: string, right: string): boolean {
  return workspaceStoreKey(left) === workspaceStoreKey(right)
}

export async function readAuthenticatedRun(
  workspace: string,
  id: string,
  auth: HostAuth,
): Promise<WorkflowRun | undefined> {
  const read = await readStored(workspace, id)
  if (read === undefined) return undefined
  // Verify the bytes as written: a legacy string record's signature covers its
  // legacy shape, then the normalized run is safe to use.
  if (!auth.verify(RUN_DOMAIN, read.raw, read.signature)) return undefined
  // The host key is shared by every workspace, so a signed run copied into
  // another workspace must not authorize anything there.
  return sameWorkspace(read.run.workspaceKey, workspace) ? read.run : undefined
}

/** Read one run for display only; never use this for authority. */
export async function readRunUnverified(
  workspace: string,
  id: string,
): Promise<WorkflowRun | undefined> {
  return (await readStored(workspace, id))?.run
}

/** Read one stored run, telling a transient read error from absent history. */
async function readStoredReporting(
  workspace: string,
  id: string,
): Promise<{ readonly parsed?: ParsedRun; readonly complete: boolean }> {
  let raw: string
  try {
    const root = await realpath(workspace)
    const target = await realpath(runPath(workspace, id))
    // A path outside the store is not ours; that is not a transient failure.
    if (!isInside(root, target)) return { complete: true }
    raw = await readFile(target, 'utf8')
  } catch (error) {
    // Only a missing file means absent history; anything else leaves the
    // listing incomplete, and an incomplete listing must never gate a close.
    return { complete: (error as NodeJS.ErrnoException).code === 'ENOENT' }
  }
  try {
    const parsed = parseStored(JSON.parse(raw))
    if (parsed === undefined || parsed.run.id !== id) return { complete: true }
    return { parsed, complete: true }
  } catch {
    // A readable file with invalid content is a permanent skip, not a fault.
    return { complete: true }
  }
}

async function readStored(workspace: string, id: string): Promise<ParsedRun | undefined> {
  return (await readStoredReporting(workspace, id)).parsed
}

export interface StoredRunEntry {
  readonly id: string
  readonly size: number
  readonly mtimeMs: number
  /** The change time; any write moves it, and `utimes` cannot restore it. */
  readonly ctimeMs: number
  /** The filesystem identity, so a rename-replacement is not the same file. */
  readonly ino: number
}

/**
 * Run files stat at once. Each stat is its own event-loop round trip, so
 * overlapping a bounded batch keeps the metadata revision cheap next to the
 * full verification it replaces.
 */
const STORE_STAT_CONCURRENCY = 16

/**
 * Every run file on disk, oldest first, as retention sees it. Only `ENOENT`
 * means absent history; any other listing or stat failure propagates so a gate
 * cannot read an unreadable store as an empty one.
 */
export async function storedRuns(workspace: string): Promise<StoredRunEntry[]> {
  let names: string[]
  try {
    names = (await readdir(runsDirectory(workspace))).filter((name) => name.endsWith('.json'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const entries: StoredRunEntry[] = []
  let next = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const name = names[next]
      if (name === undefined) return
      next += 1
      try {
        const info = await stat(join(runsDirectory(workspace), name))
        entries.push({
          id: name.slice(0, -'.json'.length),
          size: info.size,
          mtimeMs: info.mtimeMs,
          ctimeMs: info.ctimeMs,
          ino: info.ino,
        })
      } catch (error) {
        // A file another pass removed is simply gone; anything else is a fault.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(STORE_STAT_CONCURRENCY, names.length) }, worker))
  return entries.sort(
    (left, right) => left.mtimeMs - right.mtimeMs || left.id.localeCompare(right.id),
  )
}

/**
 * The store revision of one listing: a digest over every run file's identity.
 * Size and modification time alone can be restored after a replacement, so the
 * change time (which `utimes` cannot set) and the filesystem identity are part of
 * the proof. This is a freshness proof, never authentication: the runs bound to
 * the revision are what the host key signs.
 * shortcut: freshness rides on the OS change time, which user-mode writers
 * cannot restore; upgrade to a content digest if an actor able to forge file
 * times is inside the threat model.
 */
export function listingRevision(entries: readonly StoredRunEntry[]): string {
  const text = entries
    .map((entry) => `${entry.id}:${entry.size}:${entry.mtimeMs}:${entry.ctimeMs}:${entry.ino}`)
    .join('\n')
  return createHash('sha256').update(text).digest('hex')
}

/** Whether the run directory still resolves inside the workspace. */
async function runsDirectoryContained(workspace: string): Promise<boolean> {
  try {
    return isInside(await realpath(workspace), await realpath(runsDirectory(workspace)))
  } catch (error) {
    // A store that does not exist yet lists as empty; any other failure cannot
    // establish where it lives, so nothing written under it is bound.
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

/** The run-store revision and whether it proves a store this workspace owns. */
export interface RunStoreProof {
  readonly revision: string
  readonly complete: boolean
}

/** A proof that keeps straddling a write is never reissued; the caller reads fully. */
const PROOF_ATTEMPTS = 4

/**
 * The current run-store revision, from file metadata only. A warm cache compares
 * this string instead of reading every record: any in-place replacement moves a
 * file's change time, and any addition, deletion, or rename moves the listing.
 */
export async function readRunStoreProof(
  workspace: string,
  stopped?: () => boolean,
): Promise<RunStoreProof> {
  for (let attempt = 0; attempt < PROOF_ATTEMPTS; attempt += 1) {
    abortIfStopped(stopped)
    const before = await runsDirectoryProbe(workspace)
    abortIfStopped(stopped)
    const entries = await storedRuns(workspace)
    abortIfStopped(stopped)
    // A removal or rename while the entries were collected leaves a listing
    // that spans two store states: it names a record that no longer exists, or
    // misses one that does. Only a listing bounded by the same directory
    // marker proves the current revision.
    if (before !== (await runsDirectoryProbe(workspace))) continue
    const contained = await runsDirectoryContained(workspace)
    abortIfStopped(stopped)
    return { revision: listingRevision(entries), complete: contained }
  }
  throw new Error('the run store kept moving while its revision was read')
}

/** The metadata identity a revision binds for one run file. */
function runIdentity(value: {
  readonly size: number
  readonly mtimeMs: number
  readonly ctimeMs: number
  readonly ino: number
}): string {
  return `${value.size}:${value.mtimeMs}:${value.ctimeMs}:${value.ino}`
}

/**
 * A cheap cross-process change probe for the run store: its own directory's
 * identity. Every durable write renames a fresh file into the directory, so any
 * legitimate addition, replacement, or deletion moves this value.
 */
export async function runsDirectoryProbe(workspace: string): Promise<string> {
  try {
    const info = await stat(runsDirectory(workspace))
    return `${info.ino ?? 0}:${info.mtimeMs}`
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'unreadable'
  }
}

/** Domain separation for the verified-listing snapshot. */
const SNAPSHOT_DOMAIN = 'workflows/run-snapshot/v1'
/** One snapshot version; a reader ignores a version it does not understand. */
const SNAPSHOT_VERSION = 1
/** Above this many runs the snapshot is not written; full verification stands. */
const MAX_SNAPSHOT_RUNS = 4000

/** The verified listing persisted for another process of the same workspace. */
interface StoredSnapshot {
  readonly v: number
  readonly authority: string
  readonly workspaceKey: string
  readonly revision: string
  readonly complete: boolean
  readonly runs: readonly WorkflowRun[]
}

/** The snapshot file of one workspace; outside the run directory it describes. */
export function verifiedSnapshotPath(workspace: string): string {
  return join(workspace, '.dsh', 'workflows', 'runs.verified.json')
}

/**
 * The whole-history verification result another process already obtained at
 * one revision, or undefined when this process must verify the history itself:
 * another workspace, another revision, another signing authority, or a record
 * that does not verify as this key's own.
 */
export async function readVerifiedSnapshot(
  workspace: string,
  auth: HostAuth,
  revision: string,
  options: { readonly stopped?: () => boolean; readonly signal?: AbortSignal } = {},
): Promise<{ readonly runs: readonly WorkflowRun[]; readonly complete: boolean } | undefined> {
  abortIfStopped(options.stopped, options.signal)
  let raw: string
  try {
    raw = await readFile(verifiedSnapshotPath(workspace), {
      encoding: 'utf8',
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  } catch {
    abortIfStopped(options.stopped, options.signal)
    return undefined
  }
  abortIfStopped(options.stopped, options.signal)
  let record: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return undefined
    record = parsed as Record<string, unknown>
  } catch {
    return undefined
  }
  const { signature, ...rest } = record
  if (
    rest.v !== SNAPSHOT_VERSION ||
    typeof rest.authority !== 'string' ||
    typeof rest.workspaceKey !== 'string' ||
    typeof rest.revision !== 'string' ||
    typeof rest.complete !== 'boolean' ||
    !Array.isArray(rest.runs)
  ) {
    return undefined
  }
  if (rest.authority !== auth.authority()) return undefined
  if (!sameWorkspace(String(rest.workspaceKey), workspace)) return undefined
  if (rest.revision !== revision) return undefined
  if (!auth.verify(SNAPSHOT_DOMAIN, rest, signature)) return undefined
  const runs = rest.runs.filter((value): value is WorkflowRun => {
    if (typeof value !== 'object' || value === null) return false
    const candidate = value as Record<string, unknown>
    return typeof candidate.id === 'string' && typeof candidate.status === 'string'
  })
  if (runs.length !== rest.runs.length) return undefined
  return { runs, complete: rest.complete }
}

/** Publish one verified listing for the other processes of this workspace. */ export async function writeVerifiedSnapshot(
  workspace: string,
  auth: HostAuth,
  revision: string,
  runs: readonly WorkflowRun[],
  complete: boolean,
): Promise<void> {
  if (runs.length > MAX_SNAPSHOT_RUNS) return
  const body = {
    v: SNAPSHOT_VERSION,
    authority: auth.authority(),
    workspaceKey: runStoreKey(workspace),
    revision,
    complete,
    runs,
  }
  const record: StoredSnapshot & { readonly signature: string } = {
    ...body,
    signature: auth.sign(SNAPSHOT_DOMAIN, body),
  }
  const directory = join(workspace, '.dsh', 'workflows')
  await mkdir(directory, { recursive: true })
  const target = verifiedSnapshotPath(workspace)
  const temporary = `${target}.${String(process.pid)}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(temporary, `${JSON.stringify(record)}\n`, 'utf8')
  try {
    await rename(temporary, target)
  } catch (error) {
    await unlink(temporary).catch(() => undefined)
    throw error
  }
}

/** The one key two spellings of one workspace share. */
function runStoreKey(value: string): string {
  return workspaceStoreKey(value)
}

/** Every readable run in one workspace, oldest first (display only). */
export async function listRuns(workspace: string): Promise<WorkflowRun[]> {
  const runs: WorkflowRun[] = []
  for (const entry of await storedRuns(workspace)) {
    const run = await readRunUnverified(workspace, entry.id)
    if (run !== undefined) runs.push(run)
  }
  return runs.sort(
    (left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id),
  )
}

/** Every run that authenticates against the host key, with its read completeness. */
export interface ListReportingOptions {
  /** Test seam: called when the history is verified instead of reused. */
  readonly onFullVerification?: () => void | Promise<void>
  /** Cancellation of the owning turn while the history is read. */
  readonly stopped?: () => boolean
  /** Abort signal for an in-flight snapshot read. */
  readonly signal?: AbortSignal
}

function abortIfStopped(stopped?: () => boolean, signal?: AbortSignal): void {
  if (stopped?.() !== true && signal?.aborted !== true) return
  const error = new Error('the run history read was stopped')
  error.name = 'AbortError'
  throw error
}

/** The outcome of reading one listed run for verification. */
interface VerifiedStoredRun {
  readonly parsed?: ParsedRun
  /** False only for a transient read failure; a removed file is complete. */
  readonly complete: boolean
  /** True only when the bytes read belong to the identity the listing bound. */
  readonly bound: boolean
}

function missingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

/**
 * Read one listed run once and verify the signature over that read. The stat
 * taken after the read proves the bytes belong to the identity the revision was
 * built from: any write moves the change time, which `utimes` cannot restore, so
 * a replacement during the read proves no revision and is never published.
 */
async function readStoredVerified(
  workspace: string,
  entry: StoredRunEntry,
): Promise<VerifiedStoredRun> {
  const read = await readStoredReporting(workspace, entry.id)
  let after: Awaited<ReturnType<typeof stat>>
  try {
    after = await stat(runPath(workspace, entry.id))
  } catch (error) {
    // A listed file another pass removed is simply gone; anything else leaves
    // the listing incomplete, and an incomplete listing never gates a close.
    return { parsed: read.parsed, complete: read.complete && missingFile(error), bound: false }
  }
  const bound = runIdentity(after) === runIdentity(entry)
  return { parsed: read.parsed, complete: read.complete && bound, bound }
}

/**
 * Every run that authenticates against the host key. The returned revision is
 * present only when every listed file's verified bytes proved it, so a caller
 * may bind a cached value to that exact revision and drop it when the store's
 * metadata proof moves.
 */
export async function listAuthenticatedRunsReporting(
  workspace: string,
  auth: HostAuth,
  options: ListReportingOptions = {},
): Promise<{
  readonly runs: WorkflowRun[]
  readonly complete: boolean
  readonly revision?: string
}> {
  abortIfStopped(options.stopped, options.signal)
  const entries = await storedRuns(workspace)
  abortIfStopped(options.stopped, options.signal)
  // The revision is a freshness proof over each file's identity. It needs no
  // content read: an in-place replacement moves the change time, which
  // `utimes` cannot restore, and any addition, deletion, or rename moves the
  // listing itself.
  const contained = await runsDirectoryContained(workspace)
  abortIfStopped(options.stopped, options.signal)
  const revision = listingRevision(entries)
  // Reuse what another process verified at this exact revision: the snapshot is
  // signed by the current signing authority, so a forged or foreign one is a
  // miss and the history is read again.
  const snapshot = contained
    ? await readVerifiedSnapshot(workspace, auth, revision, {
        ...(options.stopped === undefined ? {} : { stopped: options.stopped }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
    : undefined
  abortIfStopped(options.stopped, options.signal)
  if (snapshot?.complete === true) {
    return { runs: [...snapshot.runs], complete: true, revision }
  }
  await options.onFullVerification?.()
  abortIfStopped(options.stopped, options.signal)
  // Verification is file I/O plus parsing per run; on Windows a sequential
  // 2000-file store takes minutes. Keep bounded parallelism and collect in
  // listing order so the result stays deterministic.
  const verified: Array<VerifiedStoredRun | undefined> = new Array(entries.length)
  let next = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next
      next += 1
      const entry = entries[index]
      if (entry === undefined) return
      abortIfStopped(options.stopped, options.signal)
      verified[index] = await readStoredVerified(workspace, entry)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(16, entries.length) }, () =>
      worker().catch((error: unknown) => {
        throw error
      }),
    ),
  )
  abortIfStopped(options.stopped, options.signal)
  const runs: WorkflowRun[] = []
  let complete = true
  let bound = contained
  for (const read of verified) {
    if (read === undefined) continue
    if (!read.complete) complete = false
    if (!read.bound) bound = false
    const parsed = read.parsed
    if (parsed === undefined) continue
    // Verify the bytes as written: a legacy string record's signature covers its
    // legacy shape, then the normalized run is safe to use.
    if (!auth.verify(RUN_DOMAIN, parsed.raw, parsed.signature)) continue
    // The host key is shared by every workspace, so a signed run copied into
    // another workspace must not authorize anything there.
    if (!sameWorkspace(parsed.run.workspaceKey, workspace)) continue
    runs.push(parsed.run)
  }
  const sorted = runs.sort(
    (left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id),
  )
  // Publish only the revision these bytes proved: a read that straddled a
  // replacement or a deletion proves nothing, and its runs must not be pinned
  // under the listing revision it happened to start from.
  const proven = complete && bound
  abortIfStopped(options.stopped, options.signal)
  if (proven) {
    await writeVerifiedSnapshot(workspace, auth, revision, sorted, true).catch(() => undefined)
  }
  return { runs: sorted, complete, ...(proven ? { revision } : {}) }
}

/** Every run that authenticates against the host key. */
export async function listAuthenticatedRuns(
  workspace: string,
  auth: HostAuth,
): Promise<WorkflowRun[]> {
  return (await listAuthenticatedRunsReporting(workspace, auth)).runs
}

/** The structured evidence shape persisted on a step: kind plus a reference. */
function withEvidenceRef(evidence: RunEvidence): RunEvidence {
  if (evidence.ref !== undefined) return evidence
  const reference =
    evidence.path ?? evidence.callId ?? evidence.detail ?? evidence.answer ?? evidence.digest
  return reference === undefined ? evidence : { ...evidence, ref: reference }
}

/** Replace one step's state and stamp the run. Pure. */
export function settleStep(
  run: WorkflowRun,
  stepId: string,
  state: StepState,
  patch: {
    readonly at?: number
    readonly evidence?: RunEvidence
    readonly reason?: string
    readonly failureClass?: string
    readonly attempts?: number
    readonly settlement?: StepSettlement
    readonly policyRefusal?: PolicyRefusalEvidence
  } = {},
): WorkflowRun {
  if (!run.steps.some((step) => step.id === stepId)) {
    throw new Error(`run "${run.id}" has no step "${stepId}"`)
  }
  const at = patch.at ?? Date.now()
  const evidence = patch.evidence === undefined ? undefined : withEvidenceRef(patch.evidence)
  const failed = state === 'blocked' || state === 'failed'
  const failureClass = failed ? (patch.failureClass ?? classifyFailure(patch.reason)) : undefined
  const previous = run.steps.find((step) => step.id === stepId)
  // A step that leaves blocked/failed keeps neither the stale class nor the
  // obsolete failure reason; only an explicit new reason survives a success.
  const reason = failed ? (patch.reason ?? previous?.reason) : patch.reason
  return {
    ...run,
    updatedAt: at,
    steps: run.steps.map((step) =>
      step.id === stepId
        ? (({
            failureClass: _oldClass,
            reason: _oldReason,
            settlement: _oldSettlement,
            policyRefusal: _oldPolicyRefusal,
            ...base
          }) => ({
            ...base,
            state,
            at,
            ...(evidence === undefined ? {} : { evidence }),
            ...(patch.attempts === undefined ? {} : { attempts: patch.attempts }),
            ...(reason === undefined ? {} : { reason }),
            ...(patch.settlement === undefined ? {} : { settlement: patch.settlement }),
            ...(failureClass === undefined ? {} : { failureClass }),
            ...(patch.policyRefusal === undefined ? {} : { policyRefusal: patch.policyRefusal }),
          }))(step)
        : step,
    ),
  }
}

/** Move a run to a terminal or blocked status and stamp it. Pure. */
export function setRunStatus(
  run: WorkflowRun,
  status: RunStatus,
  now = Date.now(),
  reason?: string,
): WorkflowRun {
  return {
    ...run,
    status,
    updatedAt: now,
    ...(reason === undefined ? {} : { reason }),
  }
}

/**
 * The interrupted replacement for a run whose session ended, or undefined when
 * the run is unaffected or already interrupted. A stale advance must use this
 * instead of persisting a non-interrupted state.
 */
export function interruptEndedRun(
  run: WorkflowRun,
  ended: boolean,
  now = Date.now(),
): WorkflowRun | undefined {
  if (!ended || run.status === 'interrupted') return undefined
  return setRunStatus(run, 'interrupted', now, 'the session ended while this run was unfinished')
}

/** Restore a step's close-gate steer budget; a dispatch count is never reset here. */
export function resetStepSteers(run: WorkflowRun, stepId: string): WorkflowRun {
  return {
    ...run,
    steps: run.steps.map((step) =>
      step.id === stepId
        ? (({ lastTurn: _lastTurn, ...rest }) => ({ ...rest, steers: 0 }))(step)
        : step,
    ),
  }
}

export function addViolation(
  run: WorkflowRun,
  detail: string,
  options: { readonly kind?: string; readonly step?: string; readonly at?: number } = {},
): WorkflowRun {
  const at = options.at ?? Date.now()
  return {
    ...run,
    updatedAt: at,
    violations: [
      ...run.violations,
      {
        ...(options.step === undefined ? {} : { stepId: options.step }),
        at,
        reason: detail,
      },
    ],
  }
}

/** Count one turn-close refusal on the run. Pure. */
export function incrementTurnBlocks(run: WorkflowRun, now = Date.now()): WorkflowRun {
  return { ...run, updatedAt: now, turnBlocks: (run.turnBlocks ?? 0) + 1 }
}

/** Reset the refusal count after the visible violation allows one close. Pure. */
export function resetTurnBlocks(run: WorkflowRun, now = Date.now()): WorkflowRun {
  return { ...run, updatedAt: now, turnBlocks: 0 }
}

/**
 * Terminally classify a run whose trigger later evaluates as not applicable.
 * The unexecuted required steps are released so retention can prune it; it is
 * never a pass.
 */
export function completeNotApplicable(run: WorkflowRun, now = Date.now()): WorkflowRun {
  let settled = run
  for (const step of run.steps) {
    if (step.state === 'open' || step.state === 'blocked' || step.state === 'failed') {
      settled = settleStep(settled, step.id, 'cancelled', { at: now, reason: 'not-applicable' })
    }
  }
  return setRunStatus(settled, 'completed', now, 'not-applicable')
}

/** Retention defaults: 30 days and 20 MB of run files. */
export const RUN_RETENTION_DAYS = 30
export const RUN_RETENTION_BYTES = 20 * 1024 * 1024
export const DAY_MS = 24 * 60 * 60 * 1000

export interface PruneOptions {
  readonly auth: HostAuth
  readonly now?: number
  readonly retentionMs?: number
  readonly maxBytes?: number
  /** Test seam: a deletion that throws never counts as removed. */
  readonly unlink?: (path: string) => Promise<void>
}

export interface PruneResult {
  readonly removed: readonly string[]
  readonly retained: readonly string[]
}

/**
 * Prune terminal runs first: expired (30 days) then, while the workspace is over
 * its byte cap, the oldest terminal run. A running or blocked run is retained.
 * Receipts live outside this directory and are never touched.
 */
export async function hasTamperedRuns(workspace: string, auth: HostAuth): Promise<boolean> {
  for (const entry of await storedRuns(workspace)) {
    if ((await readAuthenticatedRun(workspace, entry.id, auth)) === undefined) return true
  }
  return false
}

export async function pruneRuns(workspace: string, options: PruneOptions): Promise<PruneResult> {
  const now = options.now ?? Date.now()
  const retentionMs = options.retentionMs ?? RUN_RETENTION_DAYS * DAY_MS
  const maxBytes = options.maxBytes ?? RUN_RETENTION_BYTES
  const entries = await storedRuns(workspace)
  const totalBytes = entries.reduce((sum, entry) => sum + entry.size, 0)
  const hasExpired = entries.some((entry) => now - entry.mtimeMs > retentionMs)
  // Most boots have no expired file and fit the byte budget: proving every run
  // through readAuthenticatedRun here used to stall the whole host for minutes.
  if (totalBytes <= maxBytes && !hasExpired) {
    return { removed: [], retained: entries.map((entry) => entry.id) }
  }
  const runs = new Map<string, WorkflowRun | undefined>()
  if (totalBytes > maxBytes || hasExpired) {
    const listing = await listAuthenticatedRunsReporting(workspace, options.auth).catch(
      () => undefined,
    )
    if (
      listing === undefined ||
      !listing.complete ||
      listing.revision === undefined ||
      listing.revision !== listingRevision(entries)
    ) {
      return { removed: [], retained: entries.map((entry) => entry.id) }
    }
    for (const entry of entries) runs.set(entry.id, undefined)
    for (const run of listing.runs) runs.set(run.id, run)
  }
  const terminal = (id: string): boolean => {
    const run = runs.get(id)
    if (run === undefined) return false
    // Unresolved required work is a durable blocker, not prunable history.
    if (
      run.steps.some(
        (step) => step.state === 'open' || step.state === 'blocked' || step.state === 'failed',
      )
    ) {
      return false
    }
    // An interrupted run is resumable state, so it is retained like an open run.
    return run.status === 'completed' || run.status === 'cancelled' || run.status === 'failed'
  }
  const removal = options.unlink ?? unlink
  /** A failed deletion is not a removal; a missing file already satisfies it. */
  const remove = async (id: string): Promise<boolean> => {
    try {
      await removal(runPath(workspace, id))
      noteStoreWrite(workspace)
      return true
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
    }
  }
  /** Re-prove a terminal run under its lock before unlinking it. */
  const removeIfUnchanged = async (entry: StoredRunEntry): Promise<boolean> => {
    const expected = runs.get(entry.id)
    if (expected === undefined) return false
    let release: (() => Promise<void>) | undefined
    try {
      release = await acquireFileLock(
        workspace,
        `run-${entry.id.replace(/[^A-Za-z0-9._-]+/gu, '_')}`,
      )
      const fresh = await readAuthenticatedRun(workspace, entry.id, options.auth)
      if (
        fresh === undefined ||
        fresh.status !== expected.status ||
        fresh.updatedAt !== expected.updatedAt
      ) {
        return false
      }
      return await remove(entry.id)
    } catch {
      return false
    } finally {
      await release?.().catch(() => undefined)
    }
  }
  const removed: string[] = []
  const kept: StoredRunEntry[] = []
  for (const entry of entries) {
    if (
      terminal(entry.id) &&
      now - entry.mtimeMs > retentionMs &&
      (await removeIfUnchanged(entry))
    ) {
      removed.push(entry.id)
    } else {
      kept.push(entry)
    }
  }
  let total = kept.reduce((sum, entry) => sum + entry.size, 0)
  for (const entry of kept) {
    if (total <= maxBytes) break
    if (!terminal(entry.id)) continue
    if (!(await removeIfUnchanged(entry))) continue
    total -= entry.size
    removed.push(entry.id)
  }
  return {
    removed,
    retained: kept.filter((entry) => !removed.includes(entry.id)).map((entry) => entry.id),
  }
}

/** A run id's content identity for diagnostics; never a secret. */
export function runDigest(run: WorkflowRun): string {
  return createHash('sha256').update(JSON.stringify(run)).digest('hex')
}

/** A bounded one-line failure reason for a run record. */
export function runFailure(error: unknown): string {
  return errorMessage(error).slice(0, 300)
}

/** Run limits: concurrent open runs and the serialized context cap. */
export const DEFAULT_MAX_RUNS = 20
export const MAX_CONTEXT_BYTES = 4096
/** Failed tool dispatches retried before a task-review run becomes terminal. */
export const MAX_TOOL_STEP_ATTEMPTS = 3

/** A run is open while it can still be resumed or steered. */
export function isOpenRun(run: WorkflowRun): boolean {
  return run.status === 'running' || run.status === 'blocked' || run.status === 'interrupted'
}

/**
 * Whether a run consumes one of the shared admission slots. Only a run that is
 * still advancing does: an interrupted run is resumable history kept for
 * `workflows resume`, and a dead session's leftovers must never fill the limit
 * and refuse every new run.
 */
export function isLiveSlot(run: WorkflowRun): boolean {
  return run.status === 'running' || run.status === 'blocked'
}

/** The number of runs that consume an admission slot. */
export function liveSlotCount(runs: readonly WorkflowRun[]): number {
  return runs.filter(isLiveSlot).length
}

/** The number of open runs, including resumable interrupted history. */
export function openRunCount(runs: readonly WorkflowRun[]): number {
  return runs.filter(isOpenRun).length
}

/** Whether one more run would exceed the configured limit. */
export function runLimitExceeded(runs: readonly WorkflowRun[], maxRuns: number): boolean {
  return liveSlotCount(runs) >= maxRuns
}

/** The open runs of one session; a different session cannot satisfy them. */
export function sessionRunsFor(runs: readonly WorkflowRun[], session: string): WorkflowRun[] {
  return runs.filter((run) => run.session === session && isOpenRun(run))
}

/**
 * A step belongs to the run's session. Another session may see the run in the
 * view but cannot satisfy its step.
 */
export function assertRunSession(run: WorkflowRun, session: string): void {
  if (run.session !== session) {
    throw new Error(
      `run "${run.id}" belongs to session "${run.session}"; session "${session}" cannot satisfy its step`,
    )
  }
}

/** The step currently requested and still open, if any. */
export function activeStep(run: WorkflowRun): RunStep | undefined {
  return run.steps.find(
    (step) => (step.state === 'open' || step.state === 'blocked') && step.requestedAt !== undefined,
  )
}

/**
 * Request one step. A run executes one main step at a time: requesting a second
 * step while another request is still open is refused. Re-requesting the same
 * step increments its bounded steer count instead; a dispatch refusal count is
 * a different fact and is only written by the tool executor.
 */
export function requestStep(run: WorkflowRun, stepId: string, now = Date.now()): WorkflowRun {
  const target = run.steps.find((step) => step.id === stepId)
  if (target === undefined) throw new Error(`run "${run.id}" has no step "${stepId}"`)
  if (target.state !== 'open' && target.state !== 'blocked') {
    throw new Error(`run "${run.id}" step "${stepId}" is ${target.state}; it cannot be requested`)
  }
  const active = activeStep(run)
  if (active !== undefined && active.id !== stepId) {
    throw new Error(
      `run "${run.id}" already has step "${active.id}" requested; one main step runs at a time`,
    )
  }
  return {
    ...run,
    status: 'running',
    updatedAt: now,
    steps: run.steps.map((step) =>
      step.id === stepId
        ? {
            ...step,
            state: 'open',
            requestedAt: step.requestedAt ?? now,
            steers: (step.steers ?? 0) + 1,
          }
        : step,
    ),
  }
}

/** A bounded copy of a run context: an oversized value keeps its keys and a marker. */
export function boundContext(
  context: Readonly<Record<string, unknown>>,
  maxBytes = MAX_CONTEXT_BYTES,
): Readonly<Record<string, unknown>> {
  const text = JSON.stringify(context)
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes <= maxBytes) return context
  const candidate: Record<string, unknown> = { truncated: true, bytes }
  const keys: string[] = []
  for (const key of Object.keys(context).slice(0, 20)) {
    if (keys.length >= 20) break
    const name = key.slice(0, 32)
    const next = { ...candidate, keys: [...keys, name] }
    if (Buffer.byteLength(JSON.stringify(next), 'utf8') > maxBytes) break
    keys.push(name)
    candidate.keys = keys
  }
  if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') > maxBytes) {
    return { truncated: true }
  }
  return candidate
}

/**
 * Whether a context fits the signed bound once its published verdict appends the
 * consumed flag. Admission checks the final shape, so consuming a valid request
 * can never grow the signed context over the limit.
 */
export function reviewContextWithinBound(
  context: Readonly<Record<string, unknown>>,
  maxBytes = MAX_CONTEXT_BYTES,
): boolean {
  const final =
    context.explicitReview === true && context.explicitReviewConsumed !== true
      ? { ...context, explicitReviewConsumed: true }
      : context
  return Buffer.byteLength(JSON.stringify(final), 'utf8') <= maxBytes
}
