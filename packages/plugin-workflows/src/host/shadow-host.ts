import type { ShadowComparison, ShadowDifference, ShadowOutcome } from './runtime/shadow.js'
import {
  assessDowngrade,
  type DowngradeAssessment,
  type RuntimeObligationSnapshot,
  type ShadowEvaluators,
  type ShadowObservationPointKind,
  type ShadowObservationRecord,
  type ShadowObservationReport,
  ShadowObserver,
  type ShadowObserverOptions,
} from './shadow-observation.js'

/**
 * Live host-side shadow differential adapter. Host trigger and decision points
 * hand it pure legacy/runtime evaluators; the adapter records bounded in-memory
 * parity only and never invokes reviewers, publishes evidence, mutates authority
 * or writes files.
 */

export const SHADOW_PARITY_ARTIFACT_VERSION = 1
export const SHADOW_PARITY_ARTIFACT_KIND = 'workflows-shadow-parity'

export interface ShadowHostOptions extends ShadowObserverOptions {
  /** Reuse an existing bounded observer instead of constructing one. */
  readonly observer?: ShadowObserver
}

export interface ShadowParityArtifact {
  readonly v: typeof SHADOW_PARITY_ARTIFACT_VERSION
  readonly kind: typeof SHADOW_PARITY_ARTIFACT_KIND
  readonly at: number
  readonly report: ShadowObservationReport
  readonly downgrade?: DowngradeAssessment
}

export interface ShadowParityArtifactOptions {
  readonly at?: number
  readonly downgrade?: DowngradeAssessment
}

export interface ShadowRollbackAssessment {
  /** True only when shadow parity is verified with no drift and no evaluator failures. */
  readonly ownershipSwitchAllowed: boolean
  readonly parityVerified: boolean
  readonly parityBlockers: readonly string[]
  /** Fail-closed readiness of unfinished durable runtime obligations for downgrade. */
  readonly downgrade: DowngradeAssessment
}

export interface ShadowParityArtifactParseResult {
  readonly artifact?: ShadowParityArtifact
  readonly error?: string
}

/**
 * Bounded in-memory host adapter over ShadowObserver. Every evaluator is
 * synchronous and pure; a throw, thenable or malformed outcome is recorded as a
 * failure instead of reaching the host trigger/decision path.
 */
export class ShadowHost {
  private readonly observer: ShadowObserver
  private readonly now: () => number

  constructor(options: ShadowHostOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.observer =
      options.observer ??
      new ShadowObserver({
        ...(options.capacity === undefined ? {} : { capacity: options.capacity }),
        now: this.now,
      })
  }

  /** Record one trigger point evaluation; never throws into the host path. */
  observeTrigger<E extends { readonly eventId: string }>(
    point: string,
    event: E,
    evaluators: ShadowEvaluators<E>,
  ): ShadowObservationRecord | undefined {
    return this.record('trigger', point, event, evaluators)
  }

  /** Record one gate/decision point evaluation; never throws into the host path. */
  observeDecision<E extends { readonly eventId: string }>(
    point: string,
    event: E,
    evaluators: ShadowEvaluators<E>,
  ): ShadowObservationRecord | undefined {
    return this.record('decision', point, event, evaluators)
  }

  records(): readonly ShadowObservationRecord[] {
    return this.observer.records()
  }

  report(): ShadowObservationReport {
    return this.observer.report()
  }

  clear(): void {
    this.observer.clear()
  }

  /** Stable serializable artifact of the current bounded in-memory parity report. */
  artifact(options: ShadowParityArtifactOptions = {}): ShadowParityArtifact {
    return shadowParityArtifact(this.report(), {
      at: options.at ?? this.now(),
      ...(options.downgrade === undefined ? {} : { downgrade: options.downgrade }),
    })
  }

  serialize(options: ShadowParityArtifactOptions = {}): string {
    return serializeShadowParityArtifact(this.artifact(options))
  }

  /** Downgrade readiness of unfinished durable obligations; never mutates them. */
  downgrade(obligations: RuntimeObligationSnapshot): DowngradeAssessment {
    return assessDowngrade(obligations)
  }

  /** Combine live shadow parity with downgrade readiness for ownership switch/rollback. */
  assessRollback(obligations: RuntimeObligationSnapshot): ShadowRollbackAssessment {
    return assessShadowRollback(this.report(), obligations)
  }

  private record<E extends { readonly eventId: string }>(
    kind: ShadowObservationPointKind,
    point: string,
    event: E,
    evaluators: ShadowEvaluators<E>,
  ): ShadowObservationRecord | undefined {
    if (
      typeof point !== 'string' ||
      point.length === 0 ||
      typeof event !== 'object' ||
      event === null ||
      typeof (event as { readonly eventId?: unknown }).eventId !== 'string' ||
      (event as { readonly eventId: string }).eventId.length === 0
    ) {
      return undefined
    }
    try {
      return this.observer.observe(event, evaluators, { kind, id: point })
    } catch {
      // Shadow observation is diagnostic: an internal failure must never reach the host path.
      return undefined
    }
  }
}

/**
 * Fail-closed ownership-switch and rollback assessment. Switching ownership to
 * runtime needs verified parity; downgrading needs every durable runtime
 * obligation settled or an explicit controlled recovery.
 */
export function assessShadowRollback(
  report: ShadowObservationReport,
  obligations: RuntimeObligationSnapshot,
): ShadowRollbackAssessment {
  const parityBlockers: string[] = []
  if (report.compared === 0) parityBlockers.push('no-shadow-observations')
  if (report.mismatched > 0) parityBlockers.push(`shadow-parity-drift:${report.mismatched}`)
  if (report.failed > 0) parityBlockers.push(`shadow-evaluator-failure:${report.failed}`)
  const parityVerified =
    report.compared > 0 &&
    Number.isFinite(report.parity) &&
    report.verified === true &&
    report.equal === report.compared &&
    report.mismatched === 0 &&
    report.failed === 0 &&
    report.parity === 1 &&
    report.differences.length === 0
  if (!parityVerified && parityBlockers.length === 0)
    parityBlockers.push('shadow-parity-unverified')
  return {
    ownershipSwitchAllowed: parityVerified && parityBlockers.length === 0,
    parityVerified,
    parityBlockers,
    downgrade: assessDowngrade(obligations),
  }
}

export function shadowParityArtifact(
  report: ShadowObservationReport,
  options: ShadowParityArtifactOptions = {},
): ShadowParityArtifact {
  return {
    v: SHADOW_PARITY_ARTIFACT_VERSION,
    kind: SHADOW_PARITY_ARTIFACT_KIND,
    at: options.at ?? Date.now(),
    report: plainReport(report),
    ...(options.downgrade === undefined ? {} : { downgrade: plainDowngrade(options.downgrade) }),
  }
}

/** Canonical JSON with sorted keys and one trailing newline, stable across runs. */
export function serializeShadowParityArtifact(artifact: ShadowParityArtifact): string {
  return `${canonicalJson(artifact)}\n`
}

export function parseShadowParityArtifact(json: string): ShadowParityArtifactParseResult {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch (error) {
    return {
      error: `shadow parity artifact is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  if (!isRecord(value) || !hasOnlyKeys(value, ['v', 'kind', 'at', 'report', 'downgrade'])) {
    return { error: 'shadow parity artifact must be a JSON object with the versioned fields' }
  }
  if (value.v !== SHADOW_PARITY_ARTIFACT_VERSION) {
    return { error: 'shadow parity artifact version must be 1' }
  }
  if (value.kind !== SHADOW_PARITY_ARTIFACT_KIND) {
    return { error: `shadow parity artifact kind must be "${SHADOW_PARITY_ARTIFACT_KIND}"` }
  }
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) {
    return { error: 'shadow parity artifact timestamp must be a finite number' }
  }
  const report = parseReport(value.report)
  if (typeof report === 'string') return { error: report }
  const downgrade = value.downgrade === undefined ? undefined : parseDowngrade(value.downgrade)
  if (typeof downgrade === 'string') return { error: downgrade }
  return {
    artifact: {
      v: SHADOW_PARITY_ARTIFACT_VERSION,
      kind: SHADOW_PARITY_ARTIFACT_KIND,
      at: value.at,
      report,
      ...(downgrade === undefined ? {} : { downgrade }),
    },
  }
}

function plainReport(report: ShadowObservationReport): ShadowObservationReport {
  return {
    compared: report.compared,
    equal: report.equal,
    mismatched: report.mismatched,
    failed: report.failed,
    parity: report.parity,
    verified: report.verified,
    differences: report.differences.map(plainComparison),
  }
}

function plainComparison(comparison: ShadowComparison): ShadowComparison {
  return {
    eventId: comparison.eventId,
    equal: comparison.equal,
    differences: comparison.differences.map((difference) => ({
      section: difference.section,
      key: difference.key,
      ...(difference.legacy === undefined ? {} : { legacy: difference.legacy }),
      ...(difference.runtime === undefined ? {} : { runtime: difference.runtime }),
    })),
    legacy: plainOutcome(comparison.legacy),
    runtime: plainOutcome(comparison.runtime),
  }
}

function plainOutcome(outcome: ShadowOutcome): ShadowOutcome {
  return {
    triggers: { ...outcome.triggers },
    decisions: { ...outcome.decisions },
    obligations: [...outcome.obligations],
  }
}

function plainDowngrade(downgrade: DowngradeAssessment): DowngradeAssessment {
  return {
    mode: downgrade.mode,
    allowed: downgrade.allowed,
    blockers: [...downgrade.blockers],
    action: downgrade.action,
  }
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const entries = Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return `{${entries
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
    .join(',')}}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(record).every((key) => allowed.includes(key))
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function parseReport(value: unknown): ShadowObservationReport | string {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      'compared',
      'equal',
      'mismatched',
      'failed',
      'parity',
      'verified',
      'differences',
    ])
  ) {
    return 'shadow parity artifact report is malformed'
  }
  const { compared, equal, mismatched, failed, parity, verified, differences } = value
  if (
    !nonNegativeInteger(compared) ||
    !nonNegativeInteger(equal) ||
    !nonNegativeInteger(mismatched) ||
    !nonNegativeInteger(failed)
  ) {
    return 'shadow parity artifact report counts must be non-negative integers'
  }
  if (typeof parity !== 'number' || !Number.isFinite(parity) || parity < 0 || parity > 1) {
    return 'shadow parity artifact report parity must be a finite ratio in [0, 1]'
  }
  if (typeof verified !== 'boolean') {
    return 'shadow parity artifact report verified flag must be a boolean'
  }
  if (!Array.isArray(differences)) {
    return 'shadow parity artifact report differences must be a list'
  }
  const parsedDifferences: ShadowComparison[] = []
  for (const entry of differences) {
    const comparison = parseComparison(entry)
    if (typeof comparison === 'string') return comparison
    parsedDifferences.push(comparison)
  }
  return { compared, equal, mismatched, failed, parity, verified, differences: parsedDifferences }
}

function parseComparison(value: unknown): ShadowComparison | string {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['eventId', 'equal', 'differences', 'legacy', 'runtime'])
  ) {
    return 'shadow parity artifact comparison is malformed'
  }
  if (typeof value.eventId !== 'string' || typeof value.equal !== 'boolean') {
    return 'shadow parity artifact comparison identity is malformed'
  }
  if (!Array.isArray(value.differences)) {
    return 'shadow parity artifact comparison differences must be a list'
  }
  const legacy = parseOutcome(value.legacy)
  if (typeof legacy === 'string') return legacy
  const runtime = parseOutcome(value.runtime)
  if (typeof runtime === 'string') return runtime
  const differences: ShadowDifference[] = []
  for (const entry of value.differences) {
    const difference = parseDifference(entry)
    if (typeof difference === 'string') return difference
    differences.push(difference)
  }
  return {
    eventId: value.eventId,
    equal: value.equal,
    differences,
    legacy,
    runtime,
  }
}

function parseOutcome(value: unknown): ShadowOutcome | string {
  if (!isRecord(value) || !hasOnlyKeys(value, ['triggers', 'decisions', 'obligations'])) {
    return 'shadow parity artifact outcome is malformed'
  }
  const triggers = stringRecord(value.triggers)
  const decisions = stringRecord(value.decisions)
  if (triggers === undefined || decisions === undefined) {
    return 'shadow parity artifact outcome triggers and decisions must map ids to strings'
  }
  if (
    !Array.isArray(value.obligations) ||
    !value.obligations.every((entry) => typeof entry === 'string')
  ) {
    return 'shadow parity artifact outcome obligations must be a list of strings'
  }
  return { triggers, decisions, obligations: [...value.obligations] }
}

function parseDifference(value: unknown): ShadowDifference | string {
  if (!isRecord(value) || !hasOnlyKeys(value, ['section', 'key', 'legacy', 'runtime'])) {
    return 'shadow parity artifact difference is malformed'
  }
  if (
    value.section !== 'triggers' &&
    value.section !== 'decisions' &&
    value.section !== 'obligations'
  ) {
    return 'shadow parity artifact difference section is invalid'
  }
  if (typeof value.key !== 'string') return 'shadow parity artifact difference key is invalid'
  if (value.legacy !== undefined && typeof value.legacy !== 'string') {
    return 'shadow parity artifact difference legacy value must be a string'
  }
  if (value.runtime !== undefined && typeof value.runtime !== 'string') {
    return 'shadow parity artifact difference runtime value must be a string'
  }
  return {
    section: value.section,
    key: value.key,
    ...(value.legacy === undefined ? {} : { legacy: value.legacy }),
    ...(value.runtime === undefined ? {} : { runtime: value.runtime }),
  }
}

function parseDowngrade(value: unknown): DowngradeAssessment | string {
  if (!isRecord(value) || !hasOnlyKeys(value, ['mode', 'allowed', 'blockers', 'action'])) {
    return 'shadow parity artifact downgrade is malformed'
  }
  if (value.mode !== 'normal' && value.mode !== 'controlled-recovery') {
    return 'shadow parity artifact downgrade mode is invalid'
  }
  if (typeof value.allowed !== 'boolean') {
    return 'shadow parity artifact downgrade allowed flag must be a boolean'
  }
  if (
    !Array.isArray(value.blockers) ||
    !value.blockers.every((entry) => typeof entry === 'string')
  ) {
    return 'shadow parity artifact downgrade blockers must be a list of strings'
  }
  if (typeof value.action !== 'string') {
    return 'shadow parity artifact downgrade action must be a string'
  }
  return {
    mode: value.mode,
    allowed: value.allowed,
    blockers: [...value.blockers],
    action: value.action,
  }
}

function stringRecord(value: unknown): Readonly<Record<string, string>> | undefined {
  if (!isRecord(value)) return undefined
  const result: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') return undefined
    result[key] = entry
  }
  return result
}
