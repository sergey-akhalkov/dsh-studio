import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  type Definition,
  type LegacySignalState,
  type OwnershipResolution,
  resolveOwnership,
  sourceOf,
} from './definitions.js'
import {
  adHocLaneFingerprint,
  LANE_ID,
  type LaneAssignment,
  PLAN_LANE_ID,
  planHeadingFingerprint,
  startTagsOf,
  tagNamesLane,
} from './lanes.js'
import type { ConcentratedClassSummary } from './review.js'
import {
  type NumberedTaskLine,
  sectionSelectable,
  sectionSelector,
  taskLanes,
  taskSections,
} from './tasks.js'

/**
 * The release-bound retirement parity: the tracked report, its template
 * hashes, the verify settings contract, and the legacy decisions the owned
 * workflow gates reproduce. A definition may flip to `own` only when the
 * shipped report covers its template and every gate case passed.
 */

export const PARITY_CHANGE = 'retire-legacy-gates'
export const PARITY_REPORT_NAME = 'retire-legacy-gates.json'

export interface ParitySettingsEntry {
  readonly type: string
  readonly cases: readonly unknown[]
}

export interface ParityGateEntry {
  readonly cases: number
  readonly mismatches: number
  readonly status: string
}

export interface ParityRetainedEntry {
  readonly cases: number
  readonly replayed: number
  readonly status: string
}

export interface ParityReport {
  readonly v: 1
  readonly change: string
  readonly at: string
  /** Hash of the retained executable baseline the report was built from. */
  readonly baseline: string
  readonly templates: Readonly<Record<string, string>>
  readonly settings: Readonly<Record<string, ParitySettingsEntry>>
  readonly gates: Readonly<Record<string, ParityGateEntry>>
  readonly retained: Readonly<Record<string, ParityRetainedEntry>>
  readonly mismatches: readonly string[]
}

/** Deterministic JSON: sorted object keys, so a template hash is order-free. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/**
 * The parity-bound template: trigger, steps, evidence shape, gate ownership,
 * and the settings schema. Profile-provided verify values are excluded.
 */
export function templateHash(definition: Definition): string {
  const settings = definition.settings
  const template = {
    trigger: definition.trigger,
    steps: definition.steps,
    settings: {
      allowModelStart: settings.allowModelStart,
      risk: settings.risk,
      gateOwnership: settings.gateOwnership,
      // The verify definition's maxBlocks is a validated profile setting, not
      // template content; two profiles with different caps share one report.
      ...(definition.id === 'verify' ? {} : { maxBlocks: settings.maxBlocks }),
      allowIntent: settings.allowIntent,
      ...(settings.allowTools === undefined ? {} : { allowTools: settings.allowTools }),
      ...(settings.legacy === undefined ? {} : { legacy: settings.legacy }),
    },
  }
  return `sha256-${createHash('sha256').update(canonical(template)).digest('hex')}`
}

/** The five retirement ids, bound by id even if editable metadata is removed. */
const RETIREMENT_IDS: ReadonlySet<string> = new Set([
  'retro',
  'task-review',
  'verify',
  'spec-review',
  'integration-review',
])

/** No legacy signal steers, so a definition keeps its declared ownership. */
const NO_LEGACY: LegacySignalState = { installed: new Set(), enabled: new Set() }

/** The profile's effective ownership of a definition and its steps. */
function effectiveOwnership(
  definition: Definition,
  legacy: LegacySignalState | undefined,
): OwnershipResolution {
  return resolveOwnership(
    definition,
    legacy?.installed ?? NO_LEGACY.installed,
    legacy?.enabled ?? NO_LEGACY.enabled,
  )
}

/**
 * The report binds the five retirement ids whenever effectively owned, plus any
 * definition that effectively owns a retirement review signal through a step of
 * its own: the contributed change-intake runs the spec-review decision itself,
 * so it needs that signal's certification. An enabled legacy signal resolves
 * the matching definition or step to defer, so a rollback is not bound and the
 * legacy owner executes instead.
 */
export function reportBoundDefinitions(
  definitions: readonly Definition[],
  legacy?: LegacySignalState,
): Definition[] {
  return definitions.filter((definition) => {
    const resolved = effectiveOwnership(definition, legacy)
    return (
      resolved.ownership === 'own' &&
      (RETIREMENT_IDS.has(definition.id) || ownedRetirementSignals(definition, resolved).length > 0)
    )
  })
}

/**
 * The remedy for a refused retirement definition. Only the checkpoint keeps a
 * legacy switch; every other id is remedied by fixing the report.
 */
function retirementRemedy(definitionId: string): string {
  if (definitionId === 'retro') {
    return 'set checkpoint.automation: true to fall back to the legacy checkpoint gate'
  }
  return 'fix the parity report, the retained baseline, or the definition, then run pnpm workflows:parity'
}

/** The assets/parity directory, resolving from src and from lib. */
export function parityAssetDirectory(): string {
  const here = dirname(fileURLToPath(import.meta.url))
  const candidates = [resolve(here, '../assets/parity'), resolve(here, '../../assets/parity')]
  return candidates.find((candidate) => existsSync(candidate)) ?? (candidates[0] as string)
}

export function shippedParityReportPath(): string {
  return join(parityAssetDirectory(), PARITY_REPORT_NAME)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function settingsEntries(value: unknown): Record<string, ParitySettingsEntry> | undefined {
  if (!isRecord(value)) return undefined
  const entries: Record<string, ParitySettingsEntry> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry) || typeof entry.type !== 'string' || !Array.isArray(entry.cases)) {
      return undefined
    }
    entries[key] = { type: entry.type, cases: entry.cases }
  }
  return entries
}

function gateEntries(value: unknown): Record<string, ParityGateEntry> | undefined {
  if (!isRecord(value)) return undefined
  const entries: Record<string, ParityGateEntry> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (
      !isRecord(entry) ||
      typeof entry.cases !== 'number' ||
      typeof entry.mismatches !== 'number' ||
      typeof entry.status !== 'string'
    ) {
      return undefined
    }
    entries[key] = {
      cases: entry.cases,
      mismatches: entry.mismatches,
      status: entry.status,
    }
  }
  return entries
}

function retainedEntries(value: unknown): Record<string, ParityRetainedEntry> | undefined {
  if (!isRecord(value)) return undefined
  const entries: Record<string, ParityRetainedEntry> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (
      !isRecord(entry) ||
      typeof entry.cases !== 'number' ||
      typeof entry.replayed !== 'number' ||
      typeof entry.status !== 'string'
    ) {
      return undefined
    }
    entries[key] = { cases: entry.cases, replayed: entry.replayed, status: entry.status }
  }
  return entries
}

/** Read and shape-check the tracked report. */
export function readParityReport(file: string = shippedParityReportPath()): {
  report?: ParityReport
  error?: string
} {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    return { error: `the parity report "${file}" is missing or unreadable` }
  }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (error) {
    return {
      error: `the parity report "${file}" is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  if (!isRecord(value)) return { error: 'the parity report must be a JSON object' }
  const templates = value.templates
  if (
    !isRecord(templates) ||
    !Object.values(templates).every((entry) => typeof entry === 'string')
  ) {
    return { error: 'the parity report must map each template id to its hash' }
  }
  const settings = settingsEntries(value.settings)
  const gates = gateEntries(value.gates)
  if (settings === undefined || gates === undefined) {
    return { error: 'the parity report settings and gates sections are malformed' }
  }
  const retained = retainedEntries(value.retained)
  if (retained === undefined) return { error: 'the parity report retained cases are malformed' }
  if (typeof value.baseline !== 'string' || value.baseline === '') {
    return { error: 'the parity report must carry the retained baseline hash' }
  }
  if (
    !Array.isArray(value.mismatches) ||
    !value.mismatches.every((entry) => typeof entry === 'string')
  ) {
    return { error: 'the parity report mismatches must be a list of strings' }
  }
  return {
    report: {
      v: 1,
      change: String(value.change ?? ''),
      at: String(value.at ?? ''),
      baseline: value.baseline,
      templates: templates as Record<string, string>,
      settings,
      gates,
      retained,
      mismatches: value.mismatches,
    },
  }
}

/** The rollback switch a refused definition names. */
export function legacySwitchFor(plugin: string, signal: string): string {
  if (plugin === 'goal-continuity') return 'checkpoint.automation: true'
  return `enable "${plugin}/${signal}"`
}

/** The report gate key for one legacy-gate definition id. */
function gateKeyOf(definitionId: string): string {
  if (definitionId === 'retro') return 'checkpoint'
  if (definitionId === 'verify') return 'verification'
  return definitionId
}

/** A retired gate certified by the report's replayed retained cases. */
export type RetainedGate =
  | 'spec-review'
  | 'integration-review'
  | 'task-progress'
  | 'lane-assignment'

/**
 * The retirement review signals a definition effectively owns through its own
 * steps. A contributed definition such as change-intake runs the spec-review
 * decision itself, so the signal's retained replay certifies that path too. An
 * effectively deferred definition or step owns nothing.
 */
function ownedRetirementSignals(
  definition: Definition,
  resolved: OwnershipResolution,
): RetainedGate[] {
  if (resolved.ownership !== 'own') return []
  const signals = new Set<RetainedGate>()
  for (const step of definition.steps) {
    const ownership =
      resolved.steps.find((entry) => entry.id === step.id)?.ownership ?? step.ownership ?? 'own'
    if (ownership !== 'own') continue
    const signal =
      step.legacy?.signal ??
      (step.executor === 'review' && (step.id === 'spec-review' || step.id === 'integration-review')
        ? step.id
        : undefined)
    if (signal === 'spec-review' || signal === 'integration-review') signals.add(signal)
  }
  return [...signals].sort()
}

/** Whether every case of one retained group replayed with a matching decision. */
function retainedCertified(entry: ParityRetainedEntry | undefined): boolean {
  return (
    entry !== undefined &&
    entry.status === 'replayed' &&
    entry.cases > 0 &&
    entry.replayed === entry.cases
  )
}

/**
 * The runtime certification of one retired gate: a recorded mismatch, an absent
 * case table, or a replay that did not complete is a failure. A missing or
 * changed evaluator surfaces as such an entry, so the gate is never certified
 * from a stale table. Returns one line naming the cause and the rollback.
 */
export function retiredGateIssue(
  report: ParityReport | undefined,
  reportError: string | undefined,
  reportPath: string,
  group: RetainedGate,
): string | undefined {
  const remedy = `fix the parity report, the retained baseline, or the definition, then run pnpm workflows:parity`
  if (report === undefined) {
    return `the parity report is missing or unreadable at "${reportPath}" (${reportError ?? 'no report'}); ${remedy}`
  }
  const entry = report.retained[group]
  if (entry === undefined) {
    return `the parity report does not carry the retained "${group}" cases; a missing evaluator fails certification; ${remedy}`
  }
  if (!retainedCertified(entry)) {
    return `the retained "${group}" parity cases did not replay (status ${entry.status}, ${String(entry.replayed)}/${String(entry.cases)}); a missing evaluator or a decision mismatch fails certification; ${remedy}`
  }
  if (report.mismatches.length > 0) {
    const first = (report.mismatches[0] ?? '').slice(0, 200)
    return `the parity report records ${String(report.mismatches.length)} mismatch(es) ("${first}"); a decision mismatch fails certification; ${remedy}`
  }
  return undefined
}

/** Every issue that blocks one `own` definition from loading, with its id. */
export interface ParityLoadResult {
  readonly issues: readonly string[]
  readonly refused: ReadonlySet<string>
}

/**
 * Every parity issue that blocks one effectively owned definition from loading,
 * with its id. The profile's legacy signal state resolves a rolled-back
 * definition or step to defer, so it is none of parity's business.
 */
export function parityLoadIssues(
  definitions: readonly Definition[],
  report: ParityReport | undefined,
  reportPath: string,
  reportError: string | undefined,
  legacy?: LegacySignalState,
): ParityLoadResult {
  const bound = reportBoundDefinitions(definitions, legacy)
  const issues: string[] = []
  const refused = new Set<string>()
  const ownedSignals = (definition: Definition): RetainedGate[] =>
    ownedRetirementSignals(definition, effectiveOwnership(definition, legacy))
  if (bound.length === 0) return { issues, refused }
  if (report === undefined) {
    for (const definition of bound) {
      refused.add(definition.id)
      if (!RETIREMENT_IDS.has(definition.id)) {
        if (ownedSignals(definition).length > 0) {
          issues.push(
            `workflow definition "${definition.id}": fix the parity report, the retained baseline, or the definition; the parity report is missing at "${reportPath}" (${reportError ?? 'no report'})`,
          )
        }
        continue
      }
      const remedy = retirementRemedy(definition.id)
      issues.push(
        `workflow definition "${definition.id}": ${remedy}; the parity report is missing at "${reportPath}" (${reportError ?? 'no report'})`,
      )
    }
    return { issues, refused }
  }
  const mismatch =
    report.mismatches.length === 0
      ? undefined
      : `the parity report records ${String(report.mismatches.length)} mismatch(es) ("${(report.mismatches[0] ?? '').slice(0, 200)}"); a decision mismatch fails certification`
  const verifyIsBound = bound.some((definition) => definition.id === 'verify')
  for (const definition of bound) {
    if (!RETIREMENT_IDS.has(definition.id)) {
      // A contributed step owns the signal and writes the shared record, so the
      // signal's replayed retained cases certify it; no template hash covers a
      // definition the workflows plugin does not ship.
      for (const signal of ownedSignals(definition)) {
        const retained = retiredGateIssue(report, undefined, reportPath, signal)
        if (retained === undefined) continue
        refused.add(definition.id)
        issues.push(`workflow definition "${definition.id}": ${retained}`)
      }
      continue
    }
    const remedy = retirementRemedy(definition.id)
    if (mismatch !== undefined) {
      refused.add(definition.id)
      issues.push(`workflow definition "${definition.id}": ${remedy}; ${mismatch}`)
      continue
    }
    const expected = report.templates[definition.id]
    const actual = templateHash(definition)
    if (expected === undefined) {
      refused.add(definition.id)
      issues.push(
        `workflow definition "${definition.id}": ${remedy}; the parity report does not cover its template hash (actual ${actual})`,
      )
      continue
    }
    if (expected !== actual) {
      refused.add(definition.id)
      issues.push(
        `workflow definition "${definition.id}": ${remedy}; template hash ${actual} does not match the report's ${expected}`,
      )
      continue
    }
    if (definition.id === 'spec-review' || definition.id === 'integration-review') {
      const retained = retiredGateIssue(report, undefined, reportPath, definition.id)
      if (retained !== undefined) {
        refused.add(definition.id)
        issues.push(`workflow definition "${definition.id}": ${retained}`)
      }
      continue
    }
    const gate = report.gates[gateKeyOf(definition.id)]
    if (gate === undefined || gate.status !== 'pass' || gate.mismatches !== 0) {
      refused.add(definition.id)
      issues.push(
        `workflow definition "${definition.id}": ${remedy}; the parity gate is not pass (${gate?.status ?? 'missing'})`,
      )
    }
  }
  // The settings matrix gates the own verify definition in addition to its
  // template hash; a rolled-back definition is not report-bound.
  if (verifyIsBound && !verifySettingsMatrixValid(report.settings)) {
    refused.add('verify')
    issues.push(
      `workflow definition "verify": fix the parity report, the retained baseline, or the definition, then run pnpm workflows:parity; the report settings matrix must list at least two non-empty command lists and a positive safe maxBlocks above 128`,
    )
  }
  return { issues, refused }
}

/** The shipped definitions kept effective when an approved local copy is parity-refused. */
export interface ParityOverrideFallback {
  /** The certified shipped definitions that replace a refused local copy. */
  readonly definitions: readonly Definition[]
  /** The local ids the shipped definition replaces. */
  readonly replaced: ReadonlySet<string>
  /** One bounded line per refused pair, always naming the reapproval remedy. */
  readonly issues: readonly string[]
}

/**
 * The stale-local-override upgrade: a parity-refused local copy must not
 * silently remove the shipped gate. Its shipped definition stays effective
 * only when that definition passes the same ownership and parity rules;
 * otherwise both are refused and the refusal names the report and the
 * reapproval remedy.
 */
export function shippedFallbackForRefusedOverrides(
  definitions: readonly Definition[],
  shipped: readonly Definition[],
  refused: ReadonlySet<string>,
  report: ParityReport | undefined,
  reportPath: string,
  reportError: string | undefined,
  legacy?: LegacySignalState,
): ParityOverrideFallback {
  const kept: Definition[] = []
  const replaced = new Set<string>()
  const issues: string[] = []
  for (const definition of definitions) {
    if (!refused.has(definition.id) || sourceOf(definition) !== 'local') continue
    const candidate = shipped.find((entry) => entry.id === definition.id)
    if (candidate === undefined) continue
    const ownership = resolveOwnership(
      candidate,
      legacy?.installed ?? NO_LEGACY.installed,
      legacy?.enabled ?? NO_LEGACY.enabled,
    )
    const certified = parityLoadIssues([candidate], report, reportPath, reportError, legacy)
    if (ownership.issues.length === 0 && certified.refused.size === 0) {
      kept.push(candidate)
      replaced.add(definition.id)
      issues.push(
        `workflow definition "${definition.id}": the approved local copy was refused by the parity report, so the shipped definition remains effective; re-save a copy from the installed template and approve it`,
      )
    } else {
      issues.push(
        `workflow definition "${definition.id}": neither the approved local copy nor the shipped definition loads; fix the parity report with pnpm workflows:parity and re-save a copy from the installed template and approve it`,
      )
    }
  }
  return { definitions: kept, replaced, issues }
}

/** The tracked settings matrix must mirror the validated verify settings. */
function verifySettingsMatrixValid(settings: ParityReport['settings']): boolean {
  const commands = settings['verify.commands']
  const caps = settings['verify.maxBlocks']
  const validCommands =
    commands?.type === 'non-empty string list' &&
    commands.cases.length >= 2 &&
    commands.cases.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.length > 0 &&
        entry.every((command) => typeof command === 'string' && command.trim() !== ''),
    )
  const validCaps =
    caps?.type === 'positive safe integer' &&
    caps.cases.length >= 2 &&
    caps.cases.every(
      (entry) => typeof entry === 'number' && Number.isSafeInteger(entry) && entry > 0,
    ) &&
    caps.cases.some((entry) => typeof entry === 'number' && entry > 128)
  return validCommands && validCaps
}

/** The profile's verify settings: validated values outside the template hash. */
export interface VerifySettings {
  readonly commands: readonly string[]
  readonly maxBlocks: number
}

export const DEFAULT_VERIFY_SETTINGS: VerifySettings = Object.freeze({
  commands: Object.freeze([]),
  maxBlocks: 8,
})

/** Validate `workflows.verify` fail-loud with the field and its accepted shape. */
export function resolveVerifySettings(raw: unknown): VerifySettings {
  if (raw === undefined) return DEFAULT_VERIFY_SETTINGS
  if (!isRecord(raw)) {
    throw new Error(
      'workflows verify settings must be an object: { commands?: string[], maxBlocks?: number }',
    )
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'commands' && key !== 'maxBlocks') {
      throw new Error(`workflows verify has an unknown field "${key}"; use commands or maxBlocks`)
    }
  }
  let commands: readonly string[] = DEFAULT_VERIFY_SETTINGS.commands
  if (raw.commands !== undefined) {
    if (!Array.isArray(raw.commands)) {
      throw new Error('workflows verify.commands must be a list of non-empty commands')
    }
    const values: string[] = []
    for (const entry of raw.commands) {
      if (typeof entry !== 'string' || entry.trim() === '') {
        throw new Error('workflows verify.commands must contain only non-empty strings')
      }
      values.push(entry.trim())
    }
    commands = Object.freeze(values)
  }
  let maxBlocks = DEFAULT_VERIFY_SETTINGS.maxBlocks
  if (raw.maxBlocks !== undefined) {
    if (
      typeof raw.maxBlocks !== 'number' ||
      !Number.isSafeInteger(raw.maxBlocks) ||
      raw.maxBlocks < 1
    ) {
      throw new Error('workflows verify.maxBlocks must be a positive safe integer')
    }
    maxBlocks = raw.maxBlocks
  }
  return { commands, maxBlocks }
}

/** Apply the validated profile values to the shipped verify definition. */
export function withVerifySettings(definition: Definition, settings: VerifySettings): Definition {
  if (definition.id !== 'verify') return definition
  return {
    ...definition,
    settings: { ...definition.settings, maxBlocks: settings.maxBlocks },
  }
}

/* ------------------------------------------------------------------ */
/* legacy decisions reproduced by the owned gates                      */
/* ------------------------------------------------------------------ */

export interface TaskLine {
  readonly id: string
  readonly number: string
  readonly text: string
}

/** Checked numbered tasks from a tasks.md body. */
export function checkedTaskLines(markdown: string): TaskLine[] {
  const tasks: TaskLine[] = []
  for (const match of markdown.matchAll(/^\s*-\s*\[[xX]\]\s+(\d+(?:\.\d+)*)\s+(\S.*?)\s*$/gmu)) {
    const text = (match[2] ?? '').replace(/\s+/gu, ' ').trim()
    tasks.push({
      id: createHash('sha256').update(text).digest('hex').slice(0, 16),
      number: match[1] ?? '',
      text,
    })
  }
  return tasks
}

interface PortableApproval {
  readonly rule?: unknown
  readonly change?: unknown
  readonly taskId?: unknown
  readonly verdict?: unknown
  readonly target?: { readonly provider?: unknown; readonly model?: unknown }
  readonly time?: unknown
}

const PORTABLE_KEYS = new Set([
  'rule',
  'change',
  'scope',
  'taskId',
  'digest',
  'worktreeDigest',
  'verdict',
  'findings',
  'target',
  'time',
])
const PORTABLE_TARGET_KEYS = new Set(['provider', 'model', 'reasoningEffort'])
function hasMachinePath(value: string): boolean {
  return (
    /[A-Za-z]:[\\/]/.test(value) ||
    /\\\\/.test(value) ||
    /file:\/\//i.test(value) ||
    /(?:^|[\s"'=([{<`])\/[^\s"'`)\]}>]+/.test(value) ||
    /(?:^|[\s"'=([{<`])~[/\\]/.test(value)
  )
}
/**
 * The committed portable schema; unknown fields (session, runId, phase) and an
 * invalid optional worktreeDigest can never approve a completion or archive.
 */
function strictPortableApprovalError(record: Record<string, unknown>): string | undefined {
  for (const key of Object.keys(record)) {
    if (!PORTABLE_KEYS.has(key)) return `unsupported field "${key}"`
  }
  if (record.scope !== 'task') return 'scope must be "task"'
  if (typeof record.rule !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(record.rule)) {
    return 'rule must be a kebab-case rule id'
  }
  if (typeof record.change !== 'string' || !/^[a-z0-9][a-z0-9-]*$/u.test(record.change)) {
    return 'change must be a change directory name'
  }
  if (typeof record.taskId !== 'string' || !/^[0-9a-f]{16}$/u.test(record.taskId)) {
    return 'taskId must be 16 lowercase hex characters'
  }
  if (typeof record.digest !== 'string' || !/^[0-9a-f]{64}$/u.test(record.digest)) {
    return 'digest must be 64 hex characters'
  }
  if (
    record.worktreeDigest !== undefined &&
    (typeof record.worktreeDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(record.worktreeDigest))
  ) {
    return 'worktreeDigest must be 64 hex characters when present'
  }
  if (record.verdict !== 'PASS') return 'a portable approval must be a PASS'
  if (!Array.isArray(record.findings) || record.findings.length !== 0) {
    return 'a portable approval must have zero findings'
  }
  if (!isRecord(record.target)) return 'target must be an object'
  for (const key of Object.keys(record.target)) {
    if (!PORTABLE_TARGET_KEYS.has(key)) return `unsupported target field "${key}"`
  }
  for (const field of ['provider', 'model', 'reasoningEffort'] as const) {
    const value = record.target[field]
    if (value === undefined && field !== 'provider') continue
    if (typeof value !== 'string' || value.trim() === '' || hasMachinePath(value)) {
      return `target.${field} must be a clean non-empty string`
    }
  }
  if (typeof record.time !== 'string' || record.time.trim() === '' || hasMachinePath(record.time)) {
    return 'time must be a clean non-empty string'
  }
  return undefined
}

export function readPortableApproval(
  workspace: string,
  change: string,
  taskId: string,
): PortableApproval | undefined {
  try {
    const raw = JSON.parse(
      readFileSync(
        join(workspace, 'openspec', 'changes', change, 'reviews', `${taskId}.json`),
        'utf8',
      ),
    ) as unknown
    if (!isRecord(raw)) return undefined
    return strictPortableApprovalError(raw) === undefined ? (raw as PortableApproval) : undefined
  } catch {
    return undefined
  }
}

/** The marker's reviewer binding, its archive-gate settings, or its error. */
export interface ReviewApprovalBinding {
  /** Every provider whose task-review verdicts this marker accepts. */
  readonly providers?: readonly string[]
  readonly model?: string
  readonly invalid?: string
  /** Whether the marker turns portable task approvals on for its archive gate. */
  readonly archiveGate?: boolean
  /** The task-scoped review rule the marker binds. */
  readonly taskRule?: string
}

/** Whether the marker accepts a provider; an unset marker accepts every one. */
export function bindingAcceptsProvider(
  binding: ReviewApprovalBinding | undefined,
  provider: unknown,
): boolean {
  return binding?.providers === undefined || binding.providers.includes(String(provider))
}

/** The marker-pinned reviewer and archive-gate settings, or an error when the marker is invalid. */
export function reviewerBinding(workspace: string): ReviewApprovalBinding | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(join(workspace, 'openspec', 'review-approval.json'), 'utf8'))
  } catch (error) {
    // An absent marker means no binding; an unreadable or malformed marker is
    // a configuration error that must not silently drop the binding.
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? undefined
      : { invalid: 'openspec/review-approval.json is unreadable or not valid JSON' }
  }
  if (!isRecord(raw)) return { invalid: 'openspec/review-approval.json is not a JSON object' }
  const markerKeys = new Set([
    'version',
    'archiveGate',
    'taskRule',
    'reviewerProvider',
    'reviewerModel',
    'cutoff',
    'grandfathered',
  ])
  for (const key of Object.keys(raw)) {
    if (!markerKeys.has(key)) {
      return { invalid: `review-approval.json has an unknown field "${key}"` }
    }
  }
  if (raw.version !== 1) return { invalid: 'review-approval.json version must be 1' }
  if (typeof raw.archiveGate !== 'boolean') {
    return { invalid: 'review-approval.json archiveGate must be a boolean' }
  }
  if (
    raw.taskRule !== undefined &&
    (typeof raw.taskRule !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(raw.taskRule))
  ) {
    return { invalid: 'review-approval.json taskRule must be a kebab-case rule id' }
  }
  if (
    raw.cutoff !== undefined &&
    (typeof raw.cutoff !== 'string' || raw.cutoff.trim() === '' || hasMachinePath(raw.cutoff))
  ) {
    return { invalid: 'review-approval.json cutoff must be a clean string' }
  }
  if (raw.grandfathered !== undefined) {
    if (!isRecord(raw.grandfathered)) {
      return { invalid: 'review-approval.json grandfathered must be an object' }
    }
    for (const [key, value] of Object.entries(raw.grandfathered)) {
      if (!/^[a-z0-9][a-z0-9-]*$/u.test(key) || key === 'archive') {
        return { invalid: 'review-approval.json grandfathered keys must be change names' }
      }
      if (typeof value !== 'string' || value.trim() === '' || hasMachinePath(value)) {
        return { invalid: 'review-approval.json grandfathered values must be clean strings' }
      }
    }
  }
  const rawProviders = raw.reviewerProvider
  const providerList =
    rawProviders === undefined
      ? []
      : typeof rawProviders === 'string'
        ? [rawProviders]
        : Array.isArray(rawProviders)
          ? rawProviders.filter((entry): entry is string => typeof entry === 'string')
          : []
  if (
    rawProviders !== undefined &&
    (providerList.length === 0 ||
      (Array.isArray(rawProviders) && providerList.length !== rawProviders.length) ||
      providerList.some((entry) => entry.trim() === '' || hasMachinePath(entry)))
  ) {
    return { invalid: 'reviewerProvider must be a clean provider name or a list of them' }
  }
  const model = raw.reviewerModel
  if (
    model !== undefined &&
    (typeof model !== 'string' || model.trim() === '' || hasMachinePath(model))
  ) {
    return { invalid: 'reviewerModel must be a clean model name' }
  }
  return {
    ...(providerList.length === 0 ? {} : { providers: providerList }),
    ...(model === undefined ? {} : { model }),
    archiveGate: raw.archiveGate as boolean,
    ...(raw.taskRule === undefined ? {} : { taskRule: raw.taskRule as string }),
  }
}

/** One review unit: a level-2 section covering every checked task in it, or a single task. */
export interface ReviewUnit {
  /** The section key and title of a section unit; absent for a per-task unit. */
  readonly section?: { readonly key: string; readonly title: string }
  /** Every checked task the unit covers, in file order. */
  readonly covered: readonly NumberedTaskLine[]
  /** The covered checked tasks without a matching PASS/ERROR record, in file order. */
  readonly missing: readonly NumberedTaskLine[]
  /** A non-PASS verdict the unit already settled at its current round. */
  readonly settled?: ReviewUnitSettlement
}

/** A settled non-PASS verdict: no reviewer starts until the round moves. */
export interface ReviewUnitSettlement {
  readonly verdict: 'FINDINGS' | 'ERROR'
  readonly digest: string
  readonly recordPath: string
  /** The terminal ERROR's failure class, when the verdict is `ERROR`. */
  readonly failureClass?: string
  /** The settled record's repeated finding classes, when any class repeats. */
  readonly classes?: ConcentratedClassSummary
}

/** One open task-review run the review-unit text may point at. */
export interface ReviewUnitRun {
  readonly id: string
  readonly change: string
  readonly context: Readonly<Record<string, unknown>>
}

export interface ReviewUnitTextOptions {
  /** The rule the start action names; default the shipped `task-review`. */
  readonly rule?: string
  /** Open task-review runs; a run covering the unit is pointed at instead of a start. */
  readonly openRuns?: readonly ReviewUnitRun[]
  /** Resolve a unit's stored non-PASS verdict; a per-task refusal names its settlement. */
  readonly settledOf?: (
    change: string,
    unit: ReviewUnit,
  ) => Promise<ReviewUnitSettlement | undefined>
}

/** One task number list bounded so the steer's action never falls off the end. */
const MAX_UNIT_NUMBERS = 20
/** The unit text bound: the completion prefix plus one unit must fit the steer note. */
const MAX_UNIT_TEXT = 470

function boundedNumbers(tasks: readonly NumberedTaskLine[]): string {
  const shown = tasks
    .slice(0, MAX_UNIT_NUMBERS)
    .map((task) => task.number)
    .join(', ')
  return tasks.length <= MAX_UNIT_NUMBERS
    ? shown
    : `${shown}, and ${String(tasks.length - MAX_UNIT_NUMBERS)} more`
}

/** Bound a free-text field (a section key or title) without losing its start. */
function clipped(text: string, maximum: number): string {
  return text.length <= maximum ? text : `${text.slice(0, maximum - 1)}…`
}

/** Keep the action whole: the head may lose its tail, the remedy never does. */
function clampUnitText(head: string, action: string): string {
  const room = MAX_UNIT_TEXT - action.length
  return head.length <= room
    ? `${head}${action}`
    : `${head.slice(0, Math.max(0, room - 1))}…${action}`
}

/** The task ids one open run's recorded identity covers. */
function runCoveredIds(run: ReviewUnitRun): string[] {
  const context = run.context
  const covered = Array.isArray(context.taskIds)
    ? context.taskIds.filter((entry): entry is string => typeof entry === 'string')
    : []
  if (typeof context.taskId === 'string' && !covered.includes(context.taskId)) {
    covered.push(context.taskId)
  }
  return covered
}

/** The open runs of this change that cover at least one missing task of the unit. */
function pendingRunsOf(
  change: string,
  unit: ReviewUnit,
  openRuns: readonly ReviewUnitRun[],
): ReviewUnitRun[] {
  return openRuns.filter(
    (run) =>
      run.change === change && unit.missing.some((task) => runCoveredIds(run).includes(task.id)),
  )
}

/**
 * The one-line review unit: the section key and the missing task numbers (or the
 * single task) and the start action that covers them — or the open runs that
 * already cover them (or part of them). Shared by the turn-close steer and the
 * status summary.
 */
export function reviewUnitText(
  change: string,
  unit: ReviewUnit,
  options: ReviewUnitTextOptions = {},
): string {
  const rule = options.rule ?? 'task-review'
  const pending = pendingRunsOf(change, unit, options.openRuns ?? [])
  const uncovered = unit.missing.filter(
    (task) => !pending.some((run) => runCoveredIds(run).includes(task.id)),
  )
  const names = pending.map((run) => `"${run.id}"`).join(', ')
  const action = (selector: string): string => {
    if (pending.length === 0) {
      return `; start it with workflows(action: "start", definitionId: "${rule}", change: "${change}", ${selector})`
    }
    const reference =
      pending.length === 1
        ? `the open review run ${names} covers ${uncovered.length === 0 ? 'it' : 'part of it'}`
        : `the open review runs ${names} cover ${uncovered.length === 0 ? 'it' : 'part of it'}`
    return uncovered.length === 0
      ? `; ${reference}, so continue ${pending.length === 1 ? 'that run' : 'those runs'} instead of a new start`
      : `; ${reference}, so start only the uncovered tasks with workflows(action: "start", definitionId: "${rule}", change: "${change}", task: "<task id>")`
  }
  const section = unit.section
  if (section === undefined) {
    const task = unit.missing[0]
    if (task === undefined) return `change "${change}" has no outstanding review unit`
    const head = `task "${task.number} ${task.text}" (${task.id}) has no ${rule} PASS/ERROR record`
    return clampUnitText(head, action(`task: "${task.id}"`))
  }
  const head = `section "${clipped(section.key, 40)}" (${clipped(section.title, 60)}) is one review unit; missing a ${rule} PASS/ERROR record: ${boundedNumbers(unit.missing)}`
  return clampUnitText(head, action(`section: "${sectionSelector(section.key)}"`))
}

export interface TaskReviewCoverage {
  readonly ok: boolean
  /** One line per missing review unit. */
  readonly gaps: readonly string[]
}

export interface PortableTaskReview {
  /** Why the approval does not match the gate's rule; empty when it matches. */
  readonly mismatch: readonly string[]
  /** The approval's recorded time when it matches. */
  readonly time?: string
}

/**
 * The working-tree portable approval match the archive gate applies: rule,
 * change, task id, PASS verdict, and the marker's reviewer binding when
 * declared. The completion coverage and the review row share this one
 * definition, so the row can never disagree with the gate.
 */
export function portableTaskReview(
  workspace: string,
  change: string,
  task: TaskLine,
  rule: string,
  reviewer: ReviewApprovalBinding | undefined,
): PortableTaskReview {
  const record = readPortableApproval(workspace, change, task.id)
  const mismatch: string[] = []
  if (record === undefined) mismatch.push('no portable PASS record')
  else {
    if (record.rule !== rule) mismatch.push(`rule "${String(record.rule)}"`)
    if (record.change !== change) mismatch.push(`change "${String(record.change)}"`)
    if (record.taskId !== task.id) mismatch.push(`task id "${String(record.taskId)}"`)
    if (record.verdict !== 'PASS') mismatch.push(`verdict ${String(record.verdict)}`)
    const target = record.target ?? {}
    if (!bindingAcceptsProvider(reviewer, target.provider)) {
      mismatch.push(`target provider "${String(target.provider)}"`)
    }
    if (reviewer?.model !== undefined && target.model !== reviewer.model) {
      mismatch.push(`target model "${String(target.model)}"`)
    }
  }
  const time = record?.time
  return mismatch.length === 0 && typeof time === 'string' ? { mismatch, time } : { mismatch }
}

/**
 * The portable completion/archive coverage: every checked task needs a portable
 * PASS for the given task-scoped rule (default the shipped `task-review`) and
 * the marker's reviewer when one is declared. A section with two or more checked
 * tasks without a portable PASS is one section gap; a single missing task keeps
 * its own line.
 */
export function taskReviewCoverage(
  workspace: string,
  change: string,
  rule?: string,
  options: ReviewUnitTextOptions = {},
): TaskReviewCoverage {
  let markdown: string
  try {
    markdown = readFileSync(join(workspace, 'openspec', 'changes', change, 'tasks.md'), 'utf8')
  } catch {
    return {
      ok: false,
      gaps: [`openspec/changes/${change}/tasks.md is missing or unreadable`],
    }
  }
  const reviewer = reviewerBinding(workspace)
  if (reviewer?.invalid !== undefined) {
    return {
      ok: false,
      gaps: [`${reviewer.invalid}; fix openspec/review-approval.json before completing`],
    }
  }
  const effectiveRule = rule ?? reviewer?.taskRule ?? 'task-review'
  const gaps: string[] = []
  // A checked line the task parser cannot read is an unapproved checked task,
  // not an absent one; refuse the completion instead of silently skipping it.
  for (const line of markdown.split('\n')) {
    if (
      /^\s*[-*+]\s*\[[xX]\]/u.test(line) &&
      !/^\s*-\s*\[[xX]\]\s+\d+(?:\.\d+)*\s+\S/u.test(line)
    ) {
      gaps.push(
        `checked task line "${line.trim()}" is not a numbered task; fix tasks.md so its review can be matched`,
      )
    }
  }
  const taskGap = (task: TaskLine): string | undefined => {
    const { mismatch } = portableTaskReview(workspace, change, task, effectiveRule, reviewer)
    if (mismatch.length === 0) return undefined
    const unitTask = { ...task, checked: true }
    const pending = pendingRunsOf(
      change,
      { covered: [unitTask], missing: [unitTask] },
      options.openRuns ?? [],
    )
    const action =
      pending.length === 0
        ? `run workflows(action: "start", definitionId: "${effectiveRule}", change: "${change}", task: "${task.id}")`
        : `the open review run${pending.length === 1 ? '' : 's'} ${pending.map((run) => `"${run.id}"`).join(', ')} cover${pending.length === 1 ? 's' : ''} it, so continue ${pending.length === 1 ? 'that run' : 'those runs'} instead of a new start`
    return `checked task "${task.number} ${task.text}" (${task.id}) has no portable ${effectiveRule} PASS (${mismatch.join(', ')}); ${action}`
  }
  const taskGaps = checkedTaskLines(markdown).map((task) => ({ task, gap: taskGap(task) }))
  const missing = new Set(taskGaps.filter((entry) => entry.gap !== undefined).map((e) => e.task.id))
  const grouped = new Set<string>()
  // The section parser is the one resolution and the start path use, so a
  // tab-separated heading groups here too.
  const sections = taskSections(markdown)
  for (const section of sections) {
    // Tasks before the first heading are outside every section.
    if (section.title === '') continue
    // Only a key the review start can resolve names a section gap line.
    if (!sectionSelectable(markdown, section.key)) continue
    const absent = section.covered.filter((task) => missing.has(task.id))
    if (absent.length < 2) continue
    gaps.push(
      reviewUnitText(
        change,
        {
          section: { key: section.key, title: section.title },
          covered: section.covered,
          missing: absent,
        },
        {
          rule: effectiveRule,
          ...(options.openRuns === undefined ? {} : { openRuns: options.openRuns }),
        },
      ),
    )
    for (const task of absent) grouped.add(task.id)
  }
  for (const entry of taskGaps) {
    if (entry.gap === undefined || grouped.has(entry.task.id)) continue
    gaps.push(entry.gap)
  }
  return { ok: gaps.length === 0, gaps }
}

export interface CheckpointCloseRecord {
  readonly version?: unknown
  readonly checkpoint?: unknown
  readonly revision?: unknown
  readonly callId?: unknown
  readonly digest?: unknown
  readonly outcome?: unknown
  readonly lanes?: unknown
  readonly laneFingerprints?: unknown
  readonly decisions?: unknown
  readonly decisionKeys?: unknown
  readonly journalDigest?: unknown
  readonly next?: unknown
  readonly bottleneckAge?: unknown
  readonly bottleneckChanged?: unknown
  readonly epoch?: {
    readonly goalId?: unknown
    readonly objectiveDigest?: unknown
    readonly materialCounter?: unknown
  }
  readonly bottleneck?: {
    readonly id?: unknown
    readonly owner?: unknown
    readonly action?: unknown
    readonly blockingLanes?: unknown
    readonly targets?: unknown
  }
}

/** One authenticated decision persisted by the checkpoint tool. */
interface CheckpointDecisionRecord {
  readonly id: string
  readonly askCallId: string
  readonly kind: 'answered' | 'assumed'
  readonly reversible?: boolean
  /** The stored full-identity hash of `id`, aligned by the record's decision index. */
  readonly keyId?: string
  /** The stored full-identity hash of `askCallId`. */
  readonly keyAsk?: string
  /** The observed answer event the answered receipt accepted. */
  readonly answerSeq?: number
  /** Whether the record carries full-identity keys: display matching is then forbidden. */
  readonly keyed: boolean
}

/** The fixed-length identity the host stores beside a bounded decision id. */
function decisionKey(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32)
}

/** Whether a persisted decision names one complete ask call. */
function namesAsk(decision: CheckpointDecisionRecord, askCallId: string): boolean {
  return decision.keyed
    ? decision.keyAsk === decisionKey(askCallId)
    : decision.askCallId === askCallId
}

/** Whether a persisted decision names one complete question id. */
function namesQuestion(decision: CheckpointDecisionRecord, questionId: string): boolean {
  return decision.keyed ? decision.keyId === decisionKey(questionId) : decision.id === questionId
}

function persistedDecisions(record: CheckpointCloseRecord): CheckpointDecisionRecord[] {
  if (!Array.isArray(record.decisions)) return []
  const keys = Array.isArray(record.decisionKeys) ? record.decisionKeys : []
  // A record that carries decisionKeys is matched by the full pair only; the
  // display ids are clipped and redacted and can collide across questions.
  const keyed = Array.isArray(record.decisionKeys)
  return record.decisions.flatMap((entry, index) => {
    if (!isRecord(entry)) return []
    if (typeof entry.id !== 'string' || typeof entry.askCallId !== 'string') return []
    if (entry.kind !== 'answered' && entry.kind !== 'assumed') return []
    const key = keys[index]
    return [
      {
        id: entry.id,
        askCallId: entry.askCallId,
        kind: entry.kind,
        keyed,
        ...(typeof entry.reversible === 'boolean' ? { reversible: entry.reversible } : {}),
        ...(isRecord(key) && typeof key.id === 'string' ? { keyId: key.id } : {}),
        ...(isRecord(key) && typeof key.askCallId === 'string' ? { keyAsk: key.askCallId } : {}),
        ...(isRecord(key) && typeof key.answerSeq === 'number' ? { answerSeq: key.answerSeq } : {}),
      },
    ]
  })
}

/** The current material goal epoch the close compares against. */
export interface CheckpointGoalEpoch {
  readonly goalId: string
  readonly objectiveDigest: string
  readonly materialCounter: number
}

/** Recompute the write-time digest over the persisted record the close reads. */
export function checkpointRecordDigest(record: CheckpointCloseRecord): string | undefined {
  if (
    typeof record.checkpoint !== 'string' ||
    typeof record.revision !== 'number' ||
    !Array.isArray(record.decisions)
  ) {
    return undefined
  }
  const epoch =
    isRecord(record.epoch) &&
    typeof record.epoch.goalId === 'string' &&
    typeof record.epoch.objectiveDigest === 'string' &&
    typeof record.epoch.materialCounter === 'number'
      ? {
          goalId: record.epoch.goalId,
          objectiveDigest: record.epoch.objectiveDigest,
          materialCounter: record.epoch.materialCounter,
        }
      : undefined
  return createHash('sha256')
    .update(
      JSON.stringify({
        checkpointId: record.checkpoint,
        revision: record.revision,
        decisions: record.decisions,
        ...(typeof record.bottleneckAge === 'number'
          ? {
              bottleneckAge: record.bottleneckAge,
              ...(typeof record.bottleneckChanged === 'boolean'
                ? { bottleneckChanged: record.bottleneckChanged }
                : {}),
            }
          : {}),
        ...(epoch === undefined ? {} : { epoch }),
        ...(typeof record.next === 'string' ? { next: record.next } : {}),
        ...(Array.isArray(record.decisionKeys) ? { decisionKeys: record.decisionKeys } : {}),
        ...(typeof record.journalDigest === 'string'
          ? { journalDigest: record.journalDigest }
          : {}),
      }),
    )
    .digest('hex')
}

export interface CheckpointObservation {
  readonly toolName: string
  readonly arguments: Readonly<Record<string, unknown>>
  readonly ok: boolean
  readonly at?: number
  /** The tool result text; used to tell a started worker from a cached answer. */
  readonly detail?: string
  /** Observation order, so calls after the checkpoint are unambiguous. */
  readonly seq?: number
  /** The host tool-call id, so the verifier can bind the record to the latest call. */
  readonly callId?: string
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

function isWorkerStart(entry: CheckpointObservation): boolean {
  return WORKER_TOOLS.has(entry.toolName)
}

function targetMatches(
  targets: readonly string[],
  destination: string,
  workspace: string,
): boolean {
  // Remedy targets may deliberately live outside the workspace (a sibling
  // checkout); resolve both sides against the workspace and compare containment.
  const normalize = (value: string): string => {
    const absolute = resolveWorkspacePath(value, workspace).replaceAll('\\', '/')
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute
  }
  const path = normalize(destination)
  return targets.some((target) => {
    const wanted = normalize(target)
    // A filesystem-root target already ends in '/', so its prefix is treated
    // as-is instead of producing a double separator.
    const prefix = wanted.endsWith('/') ? wanted : `${wanted}/`
    return wanted === '' || path === wanted || path.startsWith(prefix)
  })
}

const WORKER_TOOLS = new Set(['subagent', 'subagent_fork', 'spawn_teammate', 'workflow'])

function resolveWorkspacePath(value: string, workspace: string): string {
  if (process.platform === 'win32' && (value === '/' || value === '\\')) {
    const drive = /^([A-Za-z]):/u.exec(workspace)?.[1]
    if (drive !== undefined) return resolve(`${drive}:/`)
  }
  const normalized = value.replaceAll('\\', '/')
  if (process.platform === 'win32' && /^\/[^/]/u.test(normalized)) {
    const drive = /^([A-Za-z]):/u.exec(workspace)?.[1]
    if (drive !== undefined) return resolve(`${drive}:${normalized}`)
  }
  return isAbsolute(normalized) ? resolve(normalized) : resolve(workspace, normalized)
}

/** A destination matches a target when it is the target or lies beneath it. */
/** A destination matches a target when it is the target or lies beneath it. */

function argumentStringValues(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(argumentStringValues)
  if (typeof value === 'object' && value !== null) {
    return Object.values(value as Record<string, unknown>).flatMap(argumentStringValues)
  }
  return []
}

function exactIdMention(value: unknown, id: string): boolean {
  if (id === '') return false
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const pattern = new RegExp(`(?:^|[^A-Za-z0-9_#-])${escaped}(?![A-Za-z0-9_#-])`, 'u')
  return argumentStringValues(value).some((text) => pattern.test(text))
}

function taggedWorkerStart(
  later: readonly CheckpointObservation[],
  checkpointId: string,
  bottleneckId?: string,
): boolean {
  return later.some((entry) => {
    if (!isWorkerStart(entry)) return false
    if (!exactIdMention(entry.arguments, checkpointId)) return false
    return bottleneckId === undefined || exactIdMention(entry.arguments, bottleneckId)
  })
}

interface LanePlan {
  readonly id: string
  readonly owner: string
  readonly scope: readonly string[]
  readonly state: string
  readonly blockedBy: readonly string[]
  readonly mode: string
}

function lanesOf(record: CheckpointCloseRecord, stored?: CheckpointCloseRecord): LanePlan[] {
  if (!Array.isArray(record.lanes)) return []
  const storedModes = new Map<string, 'read' | 'write'>()
  if (Array.isArray(stored?.lanes)) {
    for (const lane of stored.lanes.filter(isRecord)) {
      if (typeof lane.id !== 'string' || (lane.mode !== 'read' && lane.mode !== 'write')) continue
      storedModes.set(lane.id.trim(), lane.mode)
    }
  }
  return record.lanes.filter(isRecord).map((lane) => {
    const id = typeof lane.id === 'string' ? lane.id.trim() : ''
    const rawMode = lane.mode === 'read' ? 'read' : lane.mode === 'write' ? 'write' : undefined
    return {
      id,
      owner: typeof lane.owner === 'string' ? lane.owner.trim() : '',
      scope:
        typeof lane.scope === 'string'
          ? [lane.scope.trim()]
          : Array.isArray(lane.scope)
            ? stringList(lane.scope).map((entry) => entry.trim())
            : [],
      state: typeof lane.state === 'string' ? lane.state.trim() : 'running',
      blockedBy: stringList(lane.blockedBy).map((entry) => entry.trim()),
      mode: rawMode ?? storedModes.get(id) ?? 'write',
    }
  })
}

function runnableLanes(lanes: readonly LanePlan[]): LanePlan[] {
  const byId = new Map(lanes.map((lane) => [lane.id, lane]))
  return lanes.filter((lane) => {
    if (lane.state === 'done' || lane.state === 'blocked') return false
    return !lane.blockedBy.some((id) => byId.get(id)?.state !== 'done')
  })
}

function isResourceScope(value: string): boolean {
  return (
    value.startsWith('resource:') &&
    value.slice('resource:'.length).trim() !== '' &&
    !isPathResource(value)
  )
}

/** A path-valued resource is not a usable identifier: it never serializes. */
function isPathResource(value: string): boolean {
  const name = value.slice('resource:'.length).trim()
  return (
    name !== '' &&
    (name.includes('[path]') ||
      name.includes('[workspace]') ||
      /^[A-Za-z]:[\\/]|^[/\\]/u.test(name))
  )
}

/** Whether one runnable lane shares a `resource:` entry with another runnable lane. */
function resourceSerial(lane: LanePlan, runnable: readonly LanePlan[]): boolean {
  return runnable.some(
    (other) =>
      other.id !== lane.id &&
      lane.scope.some(
        (entry) => isResourceScope(entry) && other.scope.some((peer) => peer === entry),
      ),
  )
}

/** One path scope as folded path components. */
function scopeParts(value: string, workspace: string): string[] {
  const absolute = resolveWorkspacePath(value, workspace).replaceAll('\\', '/')
  const folded = process.platform === 'win32' ? absolute.toLowerCase() : absolute
  return folded.split('/').filter((part) => part !== '' && part !== '.')
}

/** Whether two owned path scopes overlap, with a `**` segment covering the rest. */
function pathScopesOverlap(
  left: readonly string[],
  right: readonly string[],
  workspace: string,
): boolean {
  const overlap = (one: readonly string[], other: readonly string[]): boolean => {
    const limit = Math.min(one.length, other.length)
    for (let index = 0; index < limit; index += 1) {
      if (one[index] === '**' || other[index] === '**') return true
      if (one[index] !== other[index]) return false
    }
    return true
  }
  // Every resource: entry is metadata, even a path-valued one that cannot serialize.
  const leftPaths = left.filter((entry) => !entry.trim().startsWith('resource:'))
  const rightPaths = right.filter((entry) => !entry.trim().startsWith('resource:'))
  return leftPaths.some((one) =>
    rightPaths.some((other) => overlap(scopeParts(one, workspace), scopeParts(other, workspace))),
  )
}

/** The human position of one lane in its checkpoint record. */
function lanePosition(lanes: readonly LanePlan[], lane: LanePlan): number {
  return lanes.indexOf(lane) + 1
}

/**
 * The fingerprint the checkpoint saved before it redacted or bounded the lane
 * plan, keyed by lane id digest. Dispatch stored this same value with the live
 * assignment, so close must not recompute it from the displayed lane: an
 * absolute scope is stored as `[workspace]/src/a.ts`.
 */
function savedLaneFingerprint(record: CheckpointCloseRecord, lane: LanePlan): string {
  const saved = Array.isArray(record.laneFingerprints)
    ? (record.laneFingerprints as readonly unknown[])
    : []
  // shortcut: a record written before the field existed falls back to the
  // displayed lane; no dispatch could have matched such a record.
  if (saved.length === 0) return adHocLaneFingerprint(lane)
  const digest = createHash('sha256').update(lane.id).digest('hex').slice(0, 16)
  for (const entry of saved) {
    if (!isRecord(entry) || typeof entry.fingerprint !== 'string') continue
    if (entry.idDigest === digest || entry.id === lane.id) return entry.fingerprint
  }
  return adHocLaneFingerprint(lane)
}

/**
 * The current lane identity and fingerprint of one checkpoint lane. A plan
 * lane is resolved through the current `tasks.md` heading; a missing heading or
 * a changed mode means the checkpoint no longer matches the plan, so the close
 * refuses a stale plan instead of silently dropping every lane.
 */
function currentLaneIdentity(
  record: CheckpointCloseRecord,
  lane: LanePlan,
  workspace: string,
):
  | {
      readonly laneKey: string
      readonly change: string
      readonly fingerprint: string
      readonly tag: string
    }
  | { readonly stale: string }
  | undefined {
  const plan = PLAN_LANE_ID.exec(lane.id)
  if (plan === null) {
    return {
      laneKey: lane.id,
      change: '',
      // A record without the saved field cannot prove a live assignment: no
      // dispatch could match it, so the lane stays missing.
      fingerprint: savedLaneFingerprint(record, lane),
      tag: lane.id,
    }
  }
  const change = plan[1] ?? ''
  let markdown: string
  try {
    markdown = readFileSync(join(workspace, 'openspec', 'changes', change, 'tasks.md'), 'utf8')
  } catch {
    // An unreadable plan is not evidence against the checkpoint.
    return undefined
  }
  const heading = taskLanes(markdown).find((entry) => entry.n === Number(plan[2]))
  if (heading === undefined) {
    return { stale: `the checkpoint lane "${lane.id}" no longer exists in the plan` }
  }
  if (heading.mode !== lane.mode) {
    return {
      stale: `the checkpoint lane "${lane.id}" changed mode from "${lane.mode}" to "${heading.mode}" in the plan`,
    }
  }
  return {
    laneKey: heading.title,
    change,
    fingerprint: planHeadingFingerprint(change, heading),
    tag: lane.id,
  }
}

/** Whether one live assignment covers a checkpoint lane's current identity. */
function assignmentCovers(
  assignment: LaneAssignment,
  identity: {
    readonly laneKey: string
    readonly change: string
    readonly fingerprint: string
    readonly tag: string
  },
): boolean {
  if (assignment.planTag !== undefined && assignment.planTag !== identity.tag) return false
  return (
    assignment.laneKey === identity.laneKey &&
    assignment.fingerprint === identity.fingerprint &&
    (identity.change === '' || assignment.change === identity.change)
  )
}

/** The checkpoint's credential-shaped text redaction, for rendered lane ids. */
function redactedLaneId(id: string, workspace: string): string {
  return id
    .split(workspace)
    .join('[workspace]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/gu, '[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/giu, 'Bearer [redacted]')
    .replace(/\bAuthorization\s*:\s*[A-Za-z]+\s+[^\s,;]+/giu, 'Authorization: [redacted]')
    .replace(
      /"([^"\\]*(?:secret|token|key|password|passwd|credential)[^"\\]*)("\s*:\s*)"(?:[^"\\]|\\.)*"/giu,
      (_match, key: string, separator: string) => `"${key}"${separator}"[redacted]"`,
    )
}

/**
 * The planning rules the shipped checkpoint close enforces: at most one
 * runnable lead lane, no overlapping path scopes (a shared resource never
 * excuses overlapping writes), a stale checkpoint when a plan heading moved,
 * and one live assignment per runnable non-lead, non-resource-serial lane.
 */
export function checkpointLaneIssue(
  record: CheckpointCloseRecord,
  workspace: string,
  assignments: readonly LaneAssignment[],
  stored?: CheckpointCloseRecord,
  maxMessageChars = 400,
): string | undefined {
  const lanes = lanesOf(record, stored)
  const runnable = runnableLanes(lanes)
  // An unnamed or scoped-less lane is part of an unreadable plan: the close
  // fails open on it instead of refusing a worker it cannot match.
  const valid = runnable.filter(
    (lane) => lane.id !== '' && lane.owner !== '' && lane.scope.length > 0,
  )
  const positions = (entries: readonly LanePlan[]): string =>
    entries.map((lane) => String(lanePosition(lanes, lane))).join(', ')
  const lead = valid.filter((lane) => lane.owner === 'lead')
  if (lead.length > 1) {
    return `the checkpoint has ${String(lead.length)} runnable lead-owned lanes (positions ${positions(lead)}); at most one runnable lane may be owned by lead, even when two lead lanes share a resource. Reassign one to a non-lead owner or order it with blockedBy`
  }
  for (let left = 0; left < valid.length; left += 1) {
    for (let right = left + 1; right < valid.length; right += 1) {
      const one = valid[left] as LanePlan
      const other = valid[right] as LanePlan
      if (!pathScopesOverlap(one.scope, other.scope, workspace)) continue
      return `lanes at positions ${String(lanePosition(lanes, one))} and ${String(lanePosition(lanes, other))} overlap in their path scopes; merge them into one lane or order one with blockedBy (a shared resource does not resolve overlapping writes)`
    }
  }
  const planChanges = new Set(
    lanes
      .map((lane) => PLAN_LANE_ID.exec(lane.id)?.[1])
      .filter((change): change is string => change !== undefined),
  )
  for (const assignment of assignments) {
    const plan = PLAN_LANE_ID.exec(assignment.planTag ?? '')
    if (plan?.[1] !== undefined) planChanges.add(plan[1])
  }
  // A live plan worker must keep its lane in every amendment: an omitted lane
  // or a relabelled lead-owned copy would orphan the running child.
  for (const assignment of assignments) {
    const plan = PLAN_LANE_ID.exec(assignment.planTag ?? '')
    if (plan === null || !planChanges.has(plan[1] ?? '')) continue
    const lane = lanes.find((entry) => entry.id === assignment.planTag)
    if (lane === undefined) {
      // Resolve the current heading first: a removed or replaced heading makes
      // the assignment obsolete, and an unrelated amendment must not be vetoed.
      if (PLAN_LANE_ID.exec(assignment.planTag ?? '') !== null) {
        const current = currentLaneIdentity(
          record,
          {
            id: assignment.planTag ?? '',
            owner: 'lane',
            scope: [],
            state: 'running',
            blockedBy: [],
            mode: assignment.mode ?? 'write',
          },
          workspace,
        )
        if (current === undefined || 'stale' in current || !assignmentCovers(assignment, current)) {
          continue
        }
      }
      const tag = assignment.planTag ?? assignment.laneKey
      const safeTag =
        LANE_ID.test(tag) && redactedLaneId(tag, workspace) === tag ? `"${tag}"` : undefined
      const position = PLAN_LANE_ID.exec(tag)?.[2]
      const label = safeTag ?? (position === undefined ? 'a live worker' : `position ${position}`)
      return `the checkpoint omits the live worker lane ${label} (checkpoint ${record.checkpoint ?? ''}); amend the checkpoint in a new work_checkpoint before the close`
    }
    // An obsolete assignment cannot veto a replacement lead lane.
    const identity = currentLaneIdentity(record, lane, workspace)
    if (identity === undefined || 'stale' in identity || !assignmentCovers(assignment, identity)) {
      continue
    }
    if (lane.owner === 'lead') {
      const tag = assignment.planTag ?? assignment.laneKey
      const safeTag =
        LANE_ID.test(tag) && redactedLaneId(tag, workspace) === tag ? `"${tag}"` : undefined
      const position = PLAN_LANE_ID.exec(tag)?.[2]
      const label = safeTag ?? (position === undefined ? 'a live worker' : `position ${position}`)
      return `the checkpoint relabels the live worker lane ${label} as lead-owned (checkpoint ${record.checkpoint ?? ''}); amend the checkpoint in a new work_checkpoint before the close`
    }
  }
  const missing: LanePlan[] = []
  for (const lane of valid) {
    if (lane.owner === 'lead' || resourceSerial(lane, valid)) continue
    const identity = currentLaneIdentity(record, lane, workspace)
    if (identity === undefined) continue
    if ('stale' in identity) return `${identity.stale}; call work_checkpoint again before the close`
    const covered = assignments.some((assignment) => assignmentCovers(assignment, identity))
    if (!covered) missing.push(lane)
  }
  if (missing.length > 0) {
    const base = `the checkpoint has runnable non-lead lanes without a live tagged worker at positions ${positions(
      missing,
    )}`
    const safe = missing.every(
      (lane) => LANE_ID.test(lane.id) && redactedLaneId(lane.id, workspace) === lane.id,
    )
    const ids = missing.map((lane) => `"${lane.id}"`).join(', ')
    const checkpointId = record.checkpoint ?? ''
    const withIds = `${base} (checkpoint ${checkpointId}; missing: ${ids}); start one tagged worker per lane whose name or description carries its lane tag, or amend the plan in a new work_checkpoint`
    if (safe && withIds.length <= maxMessageChars) return withIds
    return `${base} (checkpoint ${checkpointId}); start one tagged worker per lane whose name or description carries its lane tag, or amend the plan in a new work_checkpoint`
  }
  return undefined
}

/**
 * Whether the plan holds independent work a worker must take: any runnable
 * lane whose owner is not the lead and that is not part of a shared-resource
 * serial group. One lane is enough.
 */
export function parallelPlan(record: CheckpointCloseRecord, _workspace: string): boolean {
  const runnable = runnableLanes(lanesOf(record))
  return runnable.some((lane) => lane.owner !== 'lead' && !resourceSerial(lane, runnable))
}

/**
 * The runnable lanes without an assignment. When live assignments are supplied
 * they decide coverage by lane key and fingerprint; otherwise this is the raw
 * list a conformance check compares (no observations can cover it).
 */
export function missingWorkerLanes(
  record: CheckpointCloseRecord,
  workspace: string,
  later: readonly CheckpointObservation[],
  checkpointId: string,
  assignments?: readonly LaneAssignment[],
): LanePlan[] {
  const runnable = runnableLanes(lanesOf(record))
  return runnable.filter((lane) => {
    if (lane.id === '' || lane.owner === '' || lane.scope.length === 0) return false
    if (lane.owner === 'lead' || resourceSerial(lane, runnable)) return false
    if (assignments !== undefined) {
      const identity = currentLaneIdentity(record, lane, workspace)
      if (identity === undefined || 'stale' in identity) return false
      return !assignments.some((assignment) => assignmentCovers(assignment, identity))
    }
    return !later.some((entry) => {
      if (!isWorkerStart(entry) || !entry.ok) return false
      const tags = startTagsOf(entry.arguments)
      return tags.length === 1 && tagNamesLane(tags[0] as (typeof tags)[number], checkpointId, lane)
    })
  })
}

/**
 * The owned checkpoint rules beyond the tool's own validation: freshness, a
 * computed parallel plan needing a tagged worker, a `continue` remedy executed
 * after the checkpoint, and an aged bottleneck. Every call is judged against
 * the observations the host already recorded.
 */
export function checkpointCloseIssue(input: {
  readonly maxMessageChars?: number
  readonly record: CheckpointCloseRecord | undefined
  readonly checkpointId: string
  readonly observations: readonly CheckpointObservation[]
  readonly bottleneckAge: number
  /** False when the latest checkpoint is at or beyond the step interval. */
  readonly fresh?: boolean
  /** The time of the successful checkpoint call; only later calls count. */
  readonly checkpointAt?: number
  /** Whether any worker-start tool is visible; absent means visible. */
  readonly workerVisible?: boolean
  /** Whether the parallel-action gate is enabled; absent means enabled. */
  readonly enforceParallel?: boolean
  /** The workspace absolute/relative paths resolve against. */
  readonly workspace?: string
  /** The validated tool arguments (unredacted), preferred over the record. */
  readonly checkpointArguments?: Readonly<Record<string, unknown>>
  /** Observation order of the successful checkpoint, for exact later-call ordering. */
  readonly checkpointSeq?: number
  /**
   * The session's live lane assignments. The host verifies the child handle and
   * removes the entry on exit; the close matches the lane key and the current
   * fingerprint, never a tag substring in an old observation.
   */
  readonly assignments?: readonly LaneAssignment[]
  /** Ordered late replies to pending questions, by event order. */
  readonly questionReplies?: readonly {
    readonly askCallId: string
    readonly order: number
    readonly questionIds?: readonly string[]
  }[]
  /**
   * Every observed answer event of the goal, including one the reply filter
   * removed, so a revocation can be ordered against the accepted answer rather
   * than only against the checkpoint result.
   */
  readonly answerOrders?: readonly {
    readonly askCallId: string
    readonly order: number
    /** The durable answer event sequence the receipt pins as `answerSeq`. */
    readonly seq?: number
    readonly questionIds?: readonly string[]
  }[]
  /** Event order of the latest successful checkpoint result, for reply ordering. */
  readonly checkpointOrder?: number
  /** Timed asks of the current goal whose result is still pending. */
  readonly pendingAsks?: readonly string[]
  /** The effective assumption policy; absent means unknown, so an assumption is not eligible. */
  readonly defaultOnPending?: boolean
  /**
   * The goal supervisor's live re-check for one assumed ask. The full-identity
   * key resolves a clipped display id, and `legacy` is the saved record's
   * supported pre-v2 (version 1) marker; unknown versions need review evidence.
   */
  readonly assumptionActive?: (
    askCallId: string,
    askCallIdKey: string | undefined,
    legacy: boolean,
  ) => boolean
  /**
   * The accepted-amendment journal's read state. An unreadable journal keeps a
   * dependent answered decision open even when the checkpoint carries the answer.
   */
  readonly amendmentJournalState?: 'ok' | 'missing' | 'unreadable'
  /** The current goal epoch; an assumed decision with a stale epoch does not pass. */
  readonly epoch?: CheckpointGoalEpoch
  /**
   * Session event order of the last direct user message. An answered decision
   * written before that message was revoked and needs an amended checkpoint.
   */
  readonly lastDirectMessageSeq?: number
  /**
   * Confirmed ask supersessions: a fresh re-ask the host authorized after its
   * settled call. A reply to the prior call is covered only by the decision of
   * the call it names here, never by another call that repeats the same id.
   */
  readonly reaskLinks?: readonly {
    readonly priorAskCallId: string
    readonly askCallId: string
  }[]
}): string | undefined {
  const workspace = input.workspace ?? process.cwd()
  const record = input.record
  const rawArguments = isRecord(input.checkpointArguments) ? input.checkpointArguments : undefined
  if (record === undefined) return undefined
  // The stored lanes are the host-resolved state (a dependent lane may already be
  // blocked); the original arguments only restore a plan the record never stored.
  const lanesSource = Array.isArray(record.lanes)
    ? record
    : rawArguments !== undefined && Array.isArray(rawArguments.lanes)
      ? { ...record, lanes: rawArguments.lanes }
      : record
  const rawBottleneck =
    rawArguments !== undefined && isRecord(rawArguments.bottleneck)
      ? {
          ...record.bottleneck,
          ...(rawArguments.bottleneck as CheckpointCloseRecord['bottleneck']),
        }
      : undefined
  const later = input.observations.filter((entry) => {
    if (!entry.ok) return false
    if (input.checkpointSeq !== undefined) {
      return entry.seq !== undefined && entry.seq > input.checkpointSeq
    }
    return (
      input.checkpointAt === undefined || (entry.at !== undefined && entry.at > input.checkpointAt)
    )
  })
  const stale = input.fresh === false
  // A newer failed overwrite must keep the close pending; the older passing
  // record is superseded and cannot authorize this turn.
  let latestAttempt: CheckpointObservation | undefined
  let latestAttemptOrder = -1
  for (const [index, entry] of input.observations.entries()) {
    if (entry.toolName !== 'work_checkpoint') continue
    const order = entry.seq ?? index
    if (order > latestAttemptOrder) {
      latestAttempt = entry
      latestAttemptOrder = order
    }
  }
  if (latestAttempt !== undefined && !latestAttempt.ok) {
    return 'the latest work_checkpoint failed to record; retry it before the close'
  }
  // Every assumed decision is bound to the goal epoch it was authenticated
  // under, whatever the outcome or remedy shape of the checkpoint. An answered
  // decision is bound to its epoch and to the direct user message that revokes it.
  const allDecisions = persistedDecisions(record)
  const assumedDecisions = allDecisions.filter((decision) => decision.kind === 'assumed')
  const answeredDecisions = allDecisions.filter((decision) => decision.kind === 'answered')
  const reaskLinks = input.reaskLinks ?? []
  /** The calls a reply's decision may legally land in: its own and its confirmed re-asks. */
  const answerCallsOf = (askCallId: string): readonly string[] => {
    const calls = [askCallId]
    let current = askCallId
    for (let step = 0; step < 8; step += 1) {
      const link = reaskLinks.find((entry) => entry.priorAskCallId === current)
      if (link === undefined) break
      calls.push(link.askCallId)
      current = link.askCallId
    }
    return calls
  }
  /**
   * Whether a reply is answered by a decision for its own ask call or a
   * confirmed re-ask of it. Another call that repeats the same public question
   * id never covers it: only the host's supersession link does.
   */
  const answeredBy = (
    entries: readonly CheckpointDecisionRecord[],
    reply: { readonly askCallId: string; readonly questionIds?: readonly string[] },
  ): boolean => {
    const ids = reply.questionIds ?? []
    const calls = answerCallsOf(reply.askCallId)
    if (ids.length === 0) {
      return calls.some((call) =>
        entries.some((entry) => namesAsk(entry, call) && entry.kind === 'answered'),
      )
    }
    return ids.every((questionId) =>
      calls.some((call) =>
        entries.some(
          (entry) =>
            namesAsk(entry, call) && namesQuestion(entry, questionId) && entry.kind === 'answered',
        ),
      ),
    )
  }
  const recordedDigest = typeof record.digest === 'string' ? record.digest : undefined
  const recomputedDigest = checkpointRecordDigest(record)
  if (
    assumedDecisions.length > 0 &&
    (recordedDigest === undefined ||
      recomputedDigest === undefined ||
      recordedDigest !== recomputedDigest)
  ) {
    return 'the checkpoint records an assumed decision whose contents do not match its write-time digest; write an amended work_checkpoint before the close'
  }
  if (
    answeredDecisions.length > 0 &&
    (recordedDigest === undefined ||
      recomputedDigest === undefined ||
      recordedDigest !== recomputedDigest)
  ) {
    return 'the checkpoint records an answered decision whose contents do not match its write-time digest; write an amended work_checkpoint before the close'
  }
  if (
    recordedDigest !== undefined &&
    (recomputedDigest === undefined || recordedDigest !== recomputedDigest)
  ) {
    return 'the checkpoint record contents do not match its write-time digest; write an amended work_checkpoint before the close'
  }
  // An unreadable acceptance journal is not an absent one: a saved answered
  // decision cannot close while the evidence that authenticated it is unreadable.
  if (input.amendmentJournalState === 'unreadable' && answeredDecisions.length > 0) {
    return 'the accepted-amendment journal cannot be read; recover it and retry the close'
  }
  const recordedEpoch = record.epoch
  const epochMismatch =
    input.epoch === undefined ||
    recordedEpoch === undefined ||
    recordedEpoch.goalId !== input.epoch.goalId ||
    recordedEpoch.objectiveDigest !== input.epoch.objectiveDigest ||
    recordedEpoch.materialCounter !== input.epoch.materialCounter
  if (assumedDecisions.length > 0 && epochMismatch) {
    return 'the checkpoint records an assumed decision whose goal epoch no longer matches; write an amended work_checkpoint before the close'
  }
  if (answeredDecisions.length > 0) {
    // An answered decision is bound to its goal epoch like an assumed one. A
    // pre-goal answer carries none and is accepted only while no goal exists;
    // the adopted goal's epoch never revives it.
    if (epochMismatch && !(recordedEpoch === undefined && input.epoch === undefined)) {
      return 'the checkpoint records an answered decision whose goal epoch no longer matches; write an amended work_checkpoint before the close'
    }
    // A direct user message revokes an answered decision when it follows the
    // observed answer event the receipt accepted. Comparing it with the
    // checkpoint result alone misses a message that arrived during the final
    // rename: the result lands after that message.
    const answerEventOrder = (decision: CheckpointDecisionRecord): number | undefined => {
      const named = (entry: {
        readonly askCallId: string
        readonly questionIds?: readonly string[]
      }): boolean =>
        namesAsk(decision, entry.askCallId) &&
        (entry.questionIds === undefined ||
          entry.questionIds.length === 0 ||
          entry.questionIds.some((id) => namesQuestion(decision, id)))
      const orders = (input.answerOrders ?? [])
        .filter(named)
        .map((entry) => ({ order: entry.order, seq: entry.seq }))
      const replies = (input.questionReplies ?? [])
        .filter(named)
        .map((entry) => ({ order: entry.order, seq: undefined as number | undefined }))
      const seen = orders.length > 0 ? orders : replies
      if (seen.length === 0) return undefined
      if (decision.answerSeq !== undefined) {
        const pinned = seen.filter((entry) => entry.seq === decision.answerSeq)
        if (pinned.length > 0) return Math.max(...pinned.map((entry) => entry.order))
      }
      return Math.max(...seen.map((entry) => entry.order))
    }
    const directSeq = input.lastDirectMessageSeq
    if (directSeq !== undefined) {
      const revoked = answeredDecisions.find((decision) => {
        const order = answerEventOrder(decision)
        return order === undefined
          ? input.checkpointOrder === undefined || directSeq > input.checkpointOrder
          : directSeq > order
      })
      if (revoked !== undefined) {
        return 'the checkpoint records an answered decision revoked by a later direct user message; write an amended work_checkpoint before the close'
      }
    }
  }
  // Every assumed decision is re-checked, not only the one the bottleneck names:
  // a sibling assumption with a revoked grant invalidates the whole decision set,
  // and an unreadable or absent review cannot confirm a current-format decision.
  if (input.assumptionActive !== undefined) {
    // The record version is not in the digest; only a confirmed old-format result
    // (without the new-format marker) may claim the v1 receipt-only exception.
    const observedCheckpoint = [...(input.observations ?? [])]
      .reverse()
      .find((entry) => entry.ok && entry.toolName === 'work_checkpoint')
    const observedText =
      typeof observedCheckpoint?.detail === 'string' ? observedCheckpoint.detail : ''
    const legacyCheckpoint =
      record.version === 1 &&
      observedCheckpoint !== undefined &&
      !/\bFormat 2\b/u.test(observedText)
    const stale = assumedDecisions.find(
      (decision) =>
        !input.assumptionActive?.(decision.askCallId, decision.keyAsk, legacyCheckpoint),
    )
    if (stale !== undefined) {
      return `an assumed decision for ask ${stale.askCallId} no longer holds its grant, epoch, or trust; write an amended work_checkpoint with a fresh decision`
    }
  }
  // The producer can fail to overwrite an older done record; the latest
  // validated arguments are the authoritative attempted outcome.
  const outcome =
    typeof rawArguments?.outcome === 'string'
      ? rawArguments.outcome
      : typeof record.outcome === 'string'
        ? record.outcome
        : ''
  // The record must be the latest host-observed write, whatever its outcome: a
  // failed overwrite must not leave an older done record authorizing the close.
  const latestObserved = input.observations
    .filter((entry) => entry.ok && entry.toolName === 'work_checkpoint')
    .reduce<CheckpointObservation | undefined>(
      (last, entry) => (last === undefined || (entry.seq ?? 0) >= (last.seq ?? 0) ? entry : last),
      undefined,
    )
  if (latestObserved !== undefined) {
    const observedDigest =
      typeof latestObserved.detail === 'string'
        ? /Decision digest ([a-f0-9]{64})/u.exec(latestObserved.detail)?.[1]
        : undefined
    if (
      latestObserved.callId !== undefined &&
      (record.callId === undefined
        ? // A decision-bearing record must prove which call wrote it.
          persistedDecisions(record).length > 0
        : record.callId !== latestObserved.callId ||
          (observedDigest !== undefined && record.digest !== observedDigest))
    ) {
      return 'the checkpoint records a stale checkpoint decision; the latest host-observed work_checkpoint does not match it, so call work_checkpoint again before the close'
    }
  }
  // A pending ask still holds the current goal; the close cannot release it on a
  // plan that does not account for the unresolved question.
  if ((input.pendingAsks ?? []).length > 0) {
    return 'a question is still pending for the current goal; answer it or write an amended checkpoint before the close'
  }
  if (outcome !== 'continue') {
    // A done or satisfied plan is stale while any human answer lacks an
    // authenticated amendment written after that reply.
    const uncovered = (input.questionReplies ?? []).find((reply) => {
      if (!answeredBy(allDecisions, reply)) return true
      return input.checkpointOrder === undefined || reply.order > input.checkpointOrder
    })
    if (!stale && uncovered !== undefined) {
      return `an answer to ask ${uncovered.askCallId} has no authenticated amendment; record one before the close`
    }
    return stale
      ? 'the checkpoint is older than the configured step interval; call work_checkpoint again before the close'
      : undefined
  }
  const workerVisible = input.workerVisible !== false
  if (!stale && input.enforceParallel !== false && workerVisible) {
    const issue = checkpointLaneIssue(
      lanesSource,
      workspace,
      input.assignments ?? [],
      record,
      input.maxMessageChars,
    )
    if (issue !== undefined) return issue
  }
  const bottleneck = rawBottleneck ?? record.bottleneck
  if (bottleneck === undefined) {
    return 'the checkpoint is a continue plan without a bottleneck; call work_checkpoint with lanes, a bottleneck, and its remedy before the close'
  }
  const id = typeof bottleneck.id === 'string' ? bottleneck.id.trim() : ''
  const owner = typeof bottleneck.owner === 'string' ? bottleneck.owner.trim() : ''
  const action = typeof bottleneck.action === 'string' ? bottleneck.action.trim() : ''
  if (id === '') {
    return 'the checkpoint bottleneck has no id; refresh work_checkpoint with a named bottleneck'
  }
  let decisionEscape = false
  if (action === 'worker_start') {
    if (!taggedWorkerStart(later, input.checkpointId, id)) {
      return `execute the bottleneck remedy: start a tagged worker that names checkpoint "${input.checkpointId}" and bottleneck "${id}", or record a route change in a new work_checkpoint`
    }
  } else if (action === 'lead_action') {
    // Only a live assignment holds a worker's scope; use the scope captured at
    // start, not a submitted checkpoint scope that may have changed.
    const workerScopes = (input.assignments ?? []).flatMap((assignment) => assignment.scope ?? [])
    const targetInsideWorker = (target: string): boolean => {
      const targetParts = scopeParts(target, workspace)
      return workerScopes.some((scope) => {
        if (isResourceScope(scope)) return false
        const parts = scopeParts(scope, workspace)
        if (
          parts.length === 0 ||
          parts.length > targetParts.length + (parts.at(-1) === '**' ? 1 : 0)
        ) {
          return false
        }
        return parts.every((part, index) => part === '**' || part === targetParts[index])
      })
    }
    if (
      input.workerVisible !== false &&
      stringList(bottleneck.targets).some((target) => targetInsideWorker(target.trim()))
    ) {
      return `bottleneck "${id}" is a lead_action whose target is inside a live worker lane; use worker_start or choose a target outside every worker scope`
    }
    const workerOwned = owner !== 'lead' && workerVisible
    if (workerOwned) {
      return `bottleneck "${id}" is owned by "${owner}"; use worker_start with a call carrying "${input.checkpointId}" and "${id}", or user_decision with ask_user_question; lead_action is refused when the bottleneck owner is not "lead"`
    }
    const targets = stringList(bottleneck.targets).map((entry) => entry.trim())
    const matched = later.some(
      (entry) =>
        (entry.toolName === 'edit' || entry.toolName === 'write') &&
        [entry.arguments.path, entry.arguments.file_path].some(
          (value) => typeof value === 'string' && targetMatches(targets, value, workspace),
        ),
    )
    if (!matched) {
      return `execute the bottleneck remedy: write one of the declared targets of bottleneck "${id}" before the close`
    }
    // A final answer that arrived after the checkpoint needs its amendment even
    // when the lead action itself completed.
    const newer = (input.questionReplies ?? []).find(
      (reply) => input.checkpointOrder !== undefined && reply.order > input.checkpointOrder,
    )
    if (newer !== undefined) {
      return `an answer to ask ${newer.askCallId} arrived after the checkpoint; record an amended work_checkpoint naming it before the close`
    }
  } else if (action === 'user_decision') {
    const remedyDecisions = persistedDecisions(record)
    // A reply's own call, or a confirmed re-ask of it, covers the answer; any
    // later decision for that call satisfies the bottleneck.
    const covered = (reply: { askCallId: string; questionIds?: readonly string[] }): boolean => {
      const ids = reply.questionIds ?? []
      const calls = answerCallsOf(reply.askCallId)
      if (ids.length === 0) {
        return calls.some((call) => remedyDecisions.some((decision) => namesAsk(decision, call)))
      }
      return ids.every((questionId) =>
        calls.some((call) =>
          remedyDecisions.some(
            (decision) =>
              namesAsk(decision, call) &&
              namesQuestion(decision, questionId) &&
              decision.kind === 'answered',
          ),
        ),
      )
    }
    const uncovered = (input.questionReplies ?? []).find((reply) => !covered(reply))
    if (uncovered !== undefined) {
      return `an answer to ask ${uncovered.askCallId} has no authenticated amendment; record one before the close`
    }
    // The newest answered entry wins when a re-ask superseded the earlier call.
    const matches = remedyDecisions.filter(
      (entry) => namesQuestion(entry, id) || namesAsk(entry, id),
    )
    let matched: CheckpointDecisionRecord | undefined
    for (const entry of matches) {
      if (entry.kind === 'answered') matched = entry
    }
    if (matched === undefined) matched = matches[matches.length - 1]
    if (matched === undefined && Array.isArray(record.decisionKeys)) {
      const wanted = decisionKey(id)
      const index = record.decisionKeys.findIndex(
        (entry) => isRecord(entry) && (entry.id === wanted || entry.askCallId === wanted),
      )
      if (index >= 0) matched = remedyDecisions[index]
    }
    if (matched === undefined) {
      return `bottleneck "${id}" needs the authenticated answer or assumption recorded in an amended work_checkpoint; a dispatched or pending question alone does not satisfy it`
    }
    if (matched.kind === 'assumed') {
      if (matched.reversible !== true) {
        return `bottleneck "${id}" records an assumed decision that is not reversible; record an authenticated answer or a reversible operational default`
      }
      if (input.defaultOnPending !== true) {
        return `bottleneck "${id}" records an assumed decision while the effective defaultOnPending policy is not enabled; record the authenticated answer instead`
      }
    }
    // The record must be the latest host-observed write, not an older file a failed overwrite left behind.
    const lastCheckpointCall = input.observations
      .filter((entry) => entry.ok && entry.toolName === 'work_checkpoint')
      .reduce<CheckpointObservation | undefined>(
        (last, entry) => (last === undefined || (entry.seq ?? 0) >= (last.seq ?? 0) ? entry : last),
        undefined,
      )
    if (lastCheckpointCall === undefined) {
      return `bottleneck "${id}" has no host-observed authenticated checkpoint; call work_checkpoint again before the close`
    }
    const digest =
      typeof lastCheckpointCall.detail === 'string'
        ? /Decision digest ([a-f0-9]{64})/u.exec(lastCheckpointCall.detail)?.[1]
        : undefined
    if (
      lastCheckpointCall.callId === undefined ||
      record.callId !== lastCheckpointCall.callId ||
      digest === undefined ||
      record.digest !== digest
    ) {
      return `bottleneck "${id}" records a stale checkpoint decision; the latest host-observed work_checkpoint does not match the record, so call work_checkpoint again before the close`
    }
    // The tool result proves the call; the persisted fields prove the decision the
    // close reads. A record edited after the write keeps the same digest only if
    // this recomputation matches both copies.
    const recomputed = checkpointRecordDigest(record)
    if (recomputed === undefined || record.digest !== recomputed || digest !== recomputed) {
      return `bottleneck "${id}" records decisions that do not match its write-time digest; call work_checkpoint again before the close`
    }
    const order = input.checkpointOrder ?? lastCheckpointCall.seq
    // Any answer after the checkpoint, even for a different question, needs an
    // amendment before the close can prove the decision set is current.
    const newerAnswer = (input.questionReplies ?? []).find(
      (reply) => !namesAsk(matched, reply.askCallId) && order !== undefined && reply.order > order,
    )
    if (newerAnswer !== undefined) {
      return `a newer answer to ask ${newerAnswer.askCallId} arrived after the checkpoint; record an amended work_checkpoint naming it before the close`
    }
    if (matched.kind === 'assumed') {
      const superseded = (input.questionReplies ?? []).some(
        (reply) =>
          namesAsk(matched, reply.askCallId) && (order === undefined || reply.order > order),
      )
      if (superseded) {
        return `a late answer to the question behind bottleneck "${id}" supersedes its assumed decision; record the answered decision in a new work_checkpoint`
      }
    } else {
      // A later reply on the same call supersedes the recorded one; the newest
      // event must be the one the checkpoint recorded.
      const replies = (input.questionReplies ?? []).filter((entry) =>
        namesAsk(matched, entry.askCallId),
      )
      const lastReply = replies.at(-1)
      if (lastReply !== undefined && order !== undefined && lastReply.order > order) {
        return `a newer answer to ask ${matched.askCallId} arrived after the checkpoint; record the amended answered decision before the close`
      }
    }
    decisionEscape = true
  } else {
    return `bottleneck "${id}" has an unknown action "${action}"; use worker_start, lead_action, or user_decision`
  }
  // A changed bottleneck has not been watched for the recorded time; the
  // model restates the same object on a successful call, which keeps its age.
  // Compare normalized fields so equivalent spellings are not a change.
  const amendedBottleneck = rawArguments?.bottleneck
  const normalizeBottleneck = (value: Record<string, unknown>): string => {
    const normalizedPath = (entry: unknown): unknown =>
      typeof entry === 'string' ? entry.replaceAll('\\', '/').replace(/\/+$/u, '') : entry
    const sorted = (entry: unknown): unknown =>
      Array.isArray(entry) ? [...entry].map(normalizedPath).map(String).sort() : entry
    return JSON.stringify({
      id: typeof value.id === 'string' ? value.id.trim() : value.id,
      action: value.action,
      owner: value.owner,
      blockingLanes: sorted(value.blockingLanes),
      targets: sorted(value.targets),
    })
  }
  const changedBottleneck =
    isRecord(amendedBottleneck) && isRecord(record.bottleneck)
      ? normalizeBottleneck(amendedBottleneck) !==
        normalizeBottleneck(record.bottleneck as Record<string, unknown>)
      : false
  const age = changedBottleneck
    ? 0
    : typeof record.bottleneckAge === 'number'
      ? record.bottleneckAge
      : 0
  if (age >= input.bottleneckAge && record.bottleneckChanged !== true && !decisionEscape) {
    return `bottleneck "${id}" survived ${String(age)} consecutive checkpoints; change the owner, the blocking lane, or record an authenticated user decision before the close`
  }
  if (stale) {
    return 'the checkpoint is older than the configured step interval; call work_checkpoint again before the close'
  }
  return undefined
}

/** The completion branch: applies only when the task list is fully checked. */
export function taskReviewCompletion(
  workspace: string,
  change: string,
  options: ReviewUnitTextOptions = {},
): { readonly ok: boolean; readonly text?: string } | undefined {
  let markdown: string
  try {
    markdown = readFileSync(join(workspace, 'openspec', 'changes', change, 'tasks.md'), 'utf8')
  } catch {
    return undefined
  }
  if (/^\s*-\s*\[ \]\s+\d+(?:\.\d+)*\s+\S/mu.test(markdown)) return undefined
  const rule = reviewerBinding(workspace)?.taskRule ?? 'task-review'
  const coverage = taskReviewCoverage(workspace, change, rule, options)
  return {
    ok: coverage.ok,
    ...(coverage.gaps.length === 0
      ? {}
      : {
          text: `completion of change "${change}" requires a portable ${rule} PASS for every checked task: ${coverage.gaps.join('; ')}`,
        }),
  }
}

/** Read the retro checkpoint record's own fields; a missing record defers to the step evidence. */
export function readCheckpointRecord(
  workspace: string,
  checkpointPath: string,
): CheckpointCloseRecord | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(workspace, checkpointPath), 'utf8')) as unknown
    return isRecord(raw) ? (raw as CheckpointCloseRecord) : undefined
  } catch {
    return undefined
  }
}

/** True when a receipt exists but cannot be read; an absent receipt is not unreadable. */
export function checkpointReceiptUnreadable(workspace: string, checkpointPath: string): boolean {
  try {
    const raw = readFileSync(join(workspace, checkpointPath), 'utf8')
    JSON.parse(raw)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

/** The owned checkpoint remedy/age issue for a close, when a record exists. */
export function checkpointGateIssue(
  workspace: string,
  checkpointPath: string,
  observations: readonly CheckpointObservation[],
  bottleneckAge: number,
  options: {
    readonly fresh?: boolean
    readonly checkpointAt?: number
    readonly workerVisible?: boolean
    readonly enforceParallel?: boolean
    readonly assignments?: readonly LaneAssignment[]
    readonly questionReplies?: readonly {
      readonly askCallId: string
      readonly order: number
      readonly questionIds?: readonly string[]
    }[]
    readonly answerOrders?: readonly {
      readonly askCallId: string
      readonly order: number
      readonly seq?: number
      readonly questionIds?: readonly string[]
    }[]
    readonly checkpointOrder?: number
    readonly defaultOnPending?: boolean
    readonly epoch?: CheckpointGoalEpoch
    readonly lastDirectMessageSeq?: number
    readonly reaskLinks?: readonly {
      readonly priorAskCallId: string
      readonly askCallId: string
    }[]
  } = {},
): { readonly text: string } | undefined {
  const record = readCheckpointRecord(workspace, checkpointPath)
  if (record === undefined) {
    // A previously confirmed receipt that exists but cannot be read is not an
    // absent one: the close must refuse instead of counting an unverifiable plan.
    if (checkpointReceiptUnreadable(workspace, checkpointPath)) {
      return {
        text: `the previously confirmed receipt "${checkpointPath}" is unreadable; restore it before the close`,
      }
    }
    return undefined
  }
  const checkpoint =
    typeof (record as { readonly checkpoint?: unknown }).checkpoint === 'string'
      ? (record as { readonly checkpoint: string }).checkpoint
      : ''
  const lastCheckpointCall = observations
    .filter((entry) => entry.ok && entry.toolName === 'work_checkpoint')
    .reduce<(typeof observations)[number] | undefined>(
      (last, entry) => (last === undefined || (entry.seq ?? 0) >= (last.seq ?? 0) ? entry : last),
      undefined,
    )
  const toolArguments = lastCheckpointCall?.arguments
  const issue = checkpointCloseIssue({
    record,
    checkpointId: checkpoint,
    observations,
    bottleneckAge,
    ...options,
    workspace,
    ...(toolArguments === undefined ? {} : { checkpointArguments: toolArguments }),
    ...(lastCheckpointCall?.seq === undefined ? {} : { checkpointSeq: lastCheckpointCall.seq }),
  })
  return issue === undefined ? undefined : { text: issue }
}
