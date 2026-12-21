/**
 * Session retrospective publication, shipped with the bundle.
 *
 * The target repository is the checkout's own repository, reported by
 * `gh repo view --json nameWithOwner`; no slug is hardcoded, so the publisher
 * runs in any repository checkout the row is enabled for.
 *
 * Inputs and outcomes
 * -------------------
 * `preflight` verifies the repository identity, `gh` authentication, the
 * OpenSpec root, and the three retro labels, then returns the frozen window
 * (`{ from, to }`) and the processed positions; it freezes that window in the
 * private progress under the publisher lock. `inventory` returns the whole
 * open-and-closed issue corpus with bodies and comments. `publish --plan <file>`
 * validates the exact outgoing content, applies the plan's creates, comments,
 * labels, and state changes with read-back, records quiet windows, and commits
 * the private progress.
 *
 * Private state lives under `.dsh/session-retro/` and holds cutoffs, the pending
 * window, processed event positions, quiet-window state, and recent successful
 * windows. The Host evidence tool writes each window's positions to its own
 * window-bound `positions-*.json` file; publication finds this window's file,
 * binds it to the exact plan it applies, records that plan's identity in the
 * window record, and deletes only that file. A plan that differs from the bound
 * one cannot commit the positions; a fresh evidence collection rebinds them.
 * The directory holds no candidate text; the plan file is deleted after a
 * successful publication.
 *
 * Recovery
 * --------
 * A failure leaves the pending window and the plan in place; fix the cause and
 * rerun `publish`. A retry of the window resumes that saved plan and reconciles
 * it with the plan a re-collection submits for the same window: the recovered
 * actions still have to land, the re-collection's new evidence and matching
 * facts join them, and a disagreement about a published field stops the window
 * with both copies intact. Inventory markers reconcile a created issue whose
 * response was lost, a comment posted before a label or state update, and a
 * label or state changed before its comment. A publisher lock means another
 * invocation is live: wait for it, or after confirming no publisher is running,
 * remove the lock file the diagnostic names and retry.
 *
 * The Host keeps a new submission separate from the last accepted plan for the
 * same window. A failed token mint preserves both; a rejected submission rolls
 * back to the last accepted plan, and a first submission is removed when
 * validation refuses it. A reconciled addition to an accepted plan becomes the
 * saved copy only after validation passes. Positions lost by a repeat evidence
 * collection are excluded from the committed map and make the window incomplete
 * when no saved plan covers them.
 *
 * Identity
 * --------
 * The Host tool mints the GitHub App installation token for the call and passes
 * it through `MainOptions.env`; every `gh` child then runs with `GH_TOKEN` and
 * `GITHUB_TOKEN` set to that token, so no automation write can fall back to the
 * owner's stored login. A direct CLI run inherits its caller's environment.
 */

import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/** A standalone `Fixes` line closes its issue; a `Refs` line is deliberately not parsed. */
const FIXES = /^Fixes #(\d+)$/u

/** Every issue a proposal fixes, in file order; `Refs` and an indented example never close. */
function parseFixes(text: string): number[] {
  const issues = new Set<number>()
  for (const line of text.split(/\r?\n/u)) {
    const issue = FIXES.exec(line)?.[1]
    if (issue !== undefined) issues.add(Number(issue))
  }
  return [...issues]
}

/**
 * The repository-wide machine-path and secret rules, carried by the moved
 * publisher so the bundle depends on no repository-local `scripts/` file. They
 * mirror `scripts/lib/scan.ts`; a change to those rules is a deliberate copy.
 */
const SCAN_MACHINE_PATHS = [
  { label: 'windows drive path', pattern: /(?:^|[^A-Za-z0-9+.-])[A-Za-z]:\\(?:[^\\\s"'`]*\\)?/ },
  { label: 'windows drive path', pattern: /(?:^|[^A-Za-z0-9+.-])[A-Za-z]:\/(?![\\/])/ },
  { label: 'UNC path', pattern: /\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9$._-]+/ },
  { label: 'user home path', pattern: /\/Users\/[A-Za-z0-9._-]+\// },
  { label: 'user home path', pattern: /\/home\/[A-Za-z0-9._-]+\// },
]

const SCAN_FORBIDDEN_FILENAMES = new Set([
  '.credentials.yaml',
  '.credentials.yml',
  'id_rsa',
  'id_ed25519',
])

const SCAN_PRIVATE_KEY = /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/u

/** Machine-path findings for one virtual file, naming only the rule and its match. */
function scanMachinePathProblems(content: string): string[] {
  for (const { label, pattern } of SCAN_MACHINE_PATHS) {
    const match = pattern.exec(content)
    if (match !== null) return [`${label}: ${match[0].trim()}`]
  }
  return []
}

/** Credential findings for one virtual file. */
function scanSecretProblems(path: string, content: string): string[] {
  const name = path.slice(path.lastIndexOf('/') + 1)
  if (SCAN_FORBIDDEN_FILENAMES.has(name)) {
    return ['credential file must not be committed']
  }
  return SCAN_PRIVATE_KEY.test(content) ? ['private key material must not be committed'] : []
}

const USAGE = 'usage: session-retro <preflight|inventory|publish> [--plan <file>] [--json]'

/** Labels preflight requires and publication applies. */
export const REQUIRED_LABELS = ['retro', 'retro:repeat', 'retro:hot'] as const

/** A session must be idle this long before its activity is eligible. */
const IDLE_WINDOW_MS = 24 * 60 * 60 * 1000

/** New issues allowed per window by default, including retries. */
export const MAX_CREATES = 3

/** Consecutive fully observed windows that close an issue. */
export const QUIET_WINDOWS = 4

/** Private state directory, relative to the repository root. */
export const PROGRESS_DIRECTORY = join('.dsh', 'session-retro')

/** Recent successful windows kept in the private progress. */
const RECENT_WINDOWS = 8

/** Pages the issue inventory asks the API for. */
const INVENTORY_PER_PAGE = 100

/** Upper bound on inventory pages, so a misbehaving API cannot loop forever. */
const MAX_INVENTORY_PAGES = 100

/** The virtual filename the sanitizer reports; never a machine path. */
const SANITIZER_FILE = 'session-retro-public.md'

export interface CommandResult {
  status: number | null
  stdout: string
  stderr: string
}

export type Command = (
  command: string,
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
) => CommandResult

/** Quote one argument for the `cmd.exe /c` line an npm-installed `openspec` shim needs. */
function windowsArgument(value: string): string {
  return `"${value.replaceAll('"', '""')}"`
}

function spawnIn(
  cwd: string | undefined,
  env: NodeJS.ProcessEnv | undefined,
  command: string,
  args: readonly string[],
): CommandResult {
  const environment = env === undefined ? {} : { env }
  const windowsShim = process.platform === 'win32' && command === 'openspec'
  const result = windowsShim
    ? spawnSync(
        process.env.ComSpec ?? 'cmd.exe',
        ['/d', '/s', '/c', ['openspec', ...args.map(windowsArgument)].join(' ')],
        {
          encoding: 'utf8',
          windowsHide: true,
          windowsVerbatimArguments: true,
          ...(cwd === undefined ? {} : { cwd }),
          ...environment,
        },
      )
    : spawnSync(command, [...args], {
        encoding: 'utf8',
        windowsHide: true,
        ...(cwd === undefined ? {} : { cwd }),
        ...environment,
      })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

/**
 * The process launcher. On Windows an npm-installed `openspec` is a `cmd.exe`
 * shim that cannot be spawned directly, so the CLI is resolved through the
 * command processor the same way `packages/plugin-openspec` does.
 */
const spawn: Command = (command, args, env) => spawnIn(undefined, env, command, args)

/** The same launcher bound to one checkout, for a Host tool that may run elsewhere. */
export function processCommand(cwd: string): Command {
  return (command, args, env) => spawnIn(cwd, env, command, args)
}

/** Bind one environment to a launcher: every child sees the token, never the caller's login. */
function withEnv(command: Command, env: NodeJS.ProcessEnv | undefined): Command {
  return env === undefined ? command : (program, args) => command(program, args, env)
}

/** One failure with the exit code the CLI reports. */
export class RetroError extends Error {
  readonly exitCode: number

  constructor(message: string, exitCode = 1) {
    super(message)
    this.exitCode = exitCode
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function detailOf(result: CommandResult): string {
  const detail = result.stderr.trim()
  return detail === '' ? `exit ${String(result.status ?? 'none')}` : collapseDetail(detail)
}

function collapseDetail(value: string): string {
  return value.replace(/\s+/gu, ' ').slice(0, 300)
}

function call(command: Command, program: string, args: readonly string[]): CommandResult {
  return command(program, args)
}

function gh(command: Command, ...args: string[]): string {
  const result = call(command, 'gh', args)
  if (result.status !== 0) {
    throw new RetroError(`gh ${args[0] ?? ''} failed: ${detailOf(result)}`)
  }
  return result.stdout
}

/** Normalize content for read-back comparison: only line endings and trailing space differ. */
function normalizedContent(value: string): string {
  return value.replaceAll('\r\n', '\n').trimEnd()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// ---------------------------------------------------------------------------
// Private progress
// ---------------------------------------------------------------------------

/** The frozen eligibility window reused by retries. */
export interface PendingWindow {
  readonly from: string | null
  readonly to: string
  readonly id: string
}

/** Quiet-window state for one issue. */
export interface QuietState {
  windows: string[]
  lastRecurrenceWindow?: string
}

/** Private operational progress; never candidate text. */
export interface Progress {
  version: 1
  lastCutoff?: string
  pending?: PendingWindow
  /** The retro create cap frozen when this pending window started. */
  cap?: number
  processed: Record<string, number>
  quiet: Record<string, QuietState>
  recentWindows: Array<{
    id: string
    from: string | null
    to: string
    fullyObserved: boolean
    /** The identity of the exact plan this window committed. */
    plan?: string
    at: string
  }>
}

/** Empty progress for a first installation. */
export function emptyProgress(): Progress {
  return { version: 1, processed: {}, quiet: {}, recentWindows: [] }
}

/** Absolute progress file path under one checkout. */
export function progressFile(root: string): string {
  return resolve(root, PROGRESS_DIRECTORY, 'progress.json')
}

/**
 * The one positions file a window writes. The Host tool derives the name from
 * the same window bounds, so publication reads only this window's file and
 * another pending window's unreadable file cannot block it. Keep the scheme in
 * step with `positionsFile` in the plugin's Host module.
 */
export function positionsFileName(window: {
  readonly from: string | null
  readonly to: string
}): string {
  const id = createHash('sha256')
    .update(`${window.from ?? 'start'}\n${window.to}`)
    .digest('hex')
    .slice(0, 16)
  return `positions-${id}.json`
}

/** One window's stored positions, with the file that carries them. */
export interface StoredPositions {
  readonly file?: string
  readonly processed: Record<string, number>
  /** The plan the positions were last bound to, when a publication stamped them. */
  readonly plan?: string
  /** The last verified plan and the positions that belonged to it. */
  readonly accepted?: { readonly plan: string; readonly processed: Record<string, number> }
  /** A repeat collection lost events not covered by a saved plan. */
  readonly incomplete?: boolean
}

/** Read one stored positions file; overridable so a test can inject a read failure. */
export type PositionsReader = (file: string) => string

const readPositionsText: PositionsReader = (file) => readFileSync(file, 'utf8')

/** Absolute publisher lock path under one checkout. */
export function lockFile(root: string): string {
  return resolve(root, PROGRESS_DIRECTORY, 'publisher.lock')
}

/** Absolute default plan path under one checkout. */
export function defaultPlanFile(root: string): string {
  return resolve(root, PROGRESS_DIRECTORY, 'plan.json')
}

/** Host-staged submissions that have not yet passed publisher validation. */
export function pendingPlanFile(root: string): string {
  return `${defaultPlanFile(root)}.pending`
}

interface PositionSnapshot {
  readonly from: string | null
  readonly to: string
  readonly processed: Record<string, number>
  readonly incomplete?: boolean
}

interface PendingSubmission {
  readonly plan: string
  readonly positions?: PositionSnapshot
}

function positionMap(value: unknown): Record<string, number> | undefined {
  if (!isRecord(value)) return undefined
  const processed: Record<string, number> = {}
  for (const [session, seq] of Object.entries(value)) {
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return undefined
    processed[session] = seq
  }
  return processed
}

function readPositionSnapshot(root: string, window: PendingWindow): PositionSnapshot | undefined {
  const file = resolve(root, PROGRESS_DIRECTORY, positionsFileName(window))
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
  if (!isRecord(parsed) || !isRecord(parsed.processed)) return undefined
  if (parsed.to !== window.to || (parsed.from ?? null) !== window.from) return undefined
  const processed = positionMap(parsed.processed)
  if (processed === undefined) return undefined
  return {
    from: window.from,
    to: window.to,
    processed,
    ...(parsed.incomplete === true ? { incomplete: true } : {}),
  }
}

function readPendingSubmissions(root: string): PendingSubmission[] {
  const file = pendingPlanFile(root)
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new RetroError(
      `the pending retro submissions could not be read: ${file} (${messageOf(error)})`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new RetroError(`the pending retro submissions are unreadable: ${file}`)
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.submissions)) {
    throw new RetroError(`the pending retro submissions are malformed: ${file}`)
  }
  const entries: PendingSubmission[] = []
  for (const entry of parsed.submissions) {
    if (!isRecord(entry) || typeof entry.plan !== 'string') {
      throw new RetroError(`the pending retro submissions are malformed: ${file}`)
    }
    let positions: PositionSnapshot | undefined
    if (entry.positions !== undefined) {
      if (!isRecord(entry.positions)) {
        throw new RetroError(`the pending retro submissions are malformed: ${file}`)
      }
      const from = entry.positions.from ?? null
      const to = entry.positions.to
      const processed = positionMap(entry.positions.processed)
      if (
        (from !== null && typeof from !== 'string') ||
        typeof to !== 'string' ||
        processed === undefined ||
        (entry.positions.incomplete !== undefined &&
          typeof entry.positions.incomplete !== 'boolean')
      ) {
        throw new RetroError(`the pending retro submissions are malformed: ${file}`)
      }
      positions = {
        from,
        to,
        processed,
        ...(entry.positions.incomplete === true ? { incomplete: true } : {}),
      }
    }
    entries.push({ plan: entry.plan, ...(positions === undefined ? {} : { positions }) })
  }
  return entries
}

function savePendingSubmissions(root: string, entries: readonly PendingSubmission[]): void {
  const file = pendingPlanFile(root)
  if (entries.length === 0) {
    rmSync(file, { force: true })
    return
  }
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.${String(process.pid)}.${randomUUID()}.tmp`
  writeFileSync(
    temporary,
    `${JSON.stringify({ version: 1, submissions: entries }, null, 2)}\n`,
    'utf8',
  )
  renameSync(temporary, file)
}

/** Positions recorded by the pending submission with this exact plan identity. */
export function pendingSubmissionSnapshotForPlan(
  root: string,
  plan: Plan,
): {
  readonly found: boolean
  readonly processed?: Readonly<Record<string, number>>
  readonly incomplete?: boolean
} {
  const entries = readPendingSubmissions(root)
  const identity = planIdentity(plan)
  let foundWithoutSnapshot = false
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry === undefined) continue
    try {
      const parsed = parsePlan(entry.plan)
      if (
        parsed.window.from !== plan.window.from ||
        parsed.window.to !== plan.window.to ||
        planIdentity(parsed) !== identity
      ) {
        continue
      }
      if (
        entry.positions !== undefined &&
        entry.positions.from === plan.window.from &&
        entry.positions.to === plan.window.to
      ) {
        return {
          found: true,
          processed: entry.positions.processed,
          ...(entry.positions.incomplete === true ? { incomplete: true } : {}),
        }
      }
      foundWithoutSnapshot = true
    } catch {
      // Ignore a malformed pending entry; it cannot own a saved plan.
    }
  }
  return foundWithoutSnapshot ? { found: true } : { found: false }
}

/**
 * Persist a Host submission before the token mint or publisher checks can
 * fail. Accepted plans stay in plan.json; pending submissions never replace
 * them. A snapshot of the current window's positions keeps a later evidence
 * collection from losing the positions the pending plan observed.
 */
export function rememberPendingSubmission(
  root: string,
  planText: string,
  now = Date.now(),
): boolean {
  let incoming: Plan
  try {
    incoming = parsePlan(planText)
  } catch {
    return false
  }
  let progress: Progress
  try {
    progress = loadProgress(progressFile(root))
  } catch {
    return false
  }
  const window = progress.pending ?? windowFor(progress, now)
  if (incoming.window.from !== window.from || incoming.window.to !== window.to) return false
  const entries = readPendingSubmissions(root)
  const snapshot =
    incoming.candidates.length > 0 || entries.length === 0
      ? readPositionSnapshot(root, window)
      : undefined
  const savedPath = defaultPlanFile(root)
  let savedText: string | undefined
  try {
    savedText = readFileSync(savedPath, 'utf8')
  } catch {
    savedText = undefined
  }
  if (savedText !== undefined) {
    try {
      if (planIdentity(parsePlan(savedText)) === planIdentity(incoming)) {
        const index = entries.findIndex((entry) => entry.plan === savedText)
        if (index < 0) return true
        const existing = entries[index]
        if (existing !== undefined && existing.positions === undefined && snapshot !== undefined) {
          entries[index] = { plan: existing.plan, positions: snapshot }
          savePendingSubmissions(root, entries)
        }
        return true
      }
    } catch {
      // A provisional saved plan may not even parse; the pending entry still recovers it.
    }
  }
  const existingIndex = entries.findIndex((entry) => entry.plan === planText)
  if (existingIndex >= 0) {
    const existing = entries[existingIndex]
    if (existing !== undefined && existing.positions === undefined && snapshot !== undefined) {
      entries[existingIndex] = { plan: existing.plan, positions: snapshot }
    }
  } else {
    entries.push({ plan: planText, ...(snapshot === undefined ? {} : { positions: snapshot }) })
  }
  savePendingSubmissions(root, entries)
  return true
}

function clearPendingSubmissions(root: string): void {
  rmSync(pendingPlanFile(root), { force: true })
}

/** Legacy stash path from older builds; current publications never write it. */
export function recoveryStashFile(savedPlan: string): string {
  return `${savedPlan}.previous`
}

/** The machine-local backlog registry shared with the backlog automation. */
const BACKLOG_REGISTRY = join('.dsh', 'backlog.json')

/** Default completion label applied by the backlog automation. */
const DEFAULT_APPLY_DONE_LABEL = 'openspec-apply-done'

/** Default automation checkout suffix used by the backlog registry. */
const AUTOMATION_CHECKOUT_SUFFIX = '-automation'

/** The release closeout marker in an issue comment, current or legacy spelling. */
const CLOSEOUT_MARKER = /<!-- dsh-(?:studio|setup):closed-by=[^>]*-->/u

function readBacklogRegistry(
  root: string,
): { readonly file: string; readonly parsed: Record<string, unknown> } | undefined {
  const file = resolve(root, BACKLOG_REGISTRY)
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new RetroError(
      `the backlog registry is unreadable: ${file}; fix it before the publication`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new RetroError(
      `the backlog registry is not valid JSON: ${file}; fix it before the publication`,
    )
  }
  if (!isRecord(parsed)) {
    throw new RetroError(
      `the backlog registry is malformed: ${file}; fix it before the publication`,
    )
  }
  return { file, parsed }
}

/**
 * The configured retro job cap, lowered by the global ceiling of three. The
 * registry is owner state shared with the backlog automation; an unreadable or
 * invalid one refuses publication instead of guessing a cap.
 */
export function retroJobCap(root: string): number {
  const registry = readBacklogRegistry(root)
  if (registry === undefined) return MAX_CREATES
  const { file, parsed } = registry
  const jobs = Array.isArray(parsed.jobs) ? parsed.jobs : []
  const retro = jobs.find((job) => isRecord(job) && job.id === 'retro')
  const cap = isRecord(retro) ? retro.cap : undefined
  if (cap === undefined) return MAX_CREATES
  if (typeof cap !== 'number' || !Number.isSafeInteger(cap) || cap < 1 || cap > 100) {
    throw new RetroError(
      `the backlog registry's retro cap must be an integer between 1 and 100: ${file}`,
    )
  }
  return Math.min(cap, MAX_CREATES)
}

/** How the retrospective recognizes issues awaiting backlog release closeout. */
interface PendingReleasePolicy {
  readonly applyDoneLabel: string
  /** Checkouts whose `.dsh/backlog` state may record a confirmed implementation merge. */
  readonly stateRoots: readonly string[]
}

/** Read the configured completion label and the backlog state checkouts. */
function pendingReleasePolicy(root: string): PendingReleasePolicy {
  const registry = readBacklogRegistry(root)
  const file = registry?.file ?? resolve(root, BACKLOG_REGISTRY)
  const parsed = registry?.parsed ?? {}
  const rawLabels = parsed.labels
  if (rawLabels !== undefined && !isRecord(rawLabels)) {
    throw new RetroError(`the backlog registry's labels must be an object: ${file}`)
  }
  const rawApplyDone = isRecord(rawLabels) ? rawLabels.applyDone : undefined
  let applyDoneLabel = DEFAULT_APPLY_DONE_LABEL
  if (rawApplyDone !== undefined) {
    if (typeof rawApplyDone !== 'string' || rawApplyDone.trim() === '') {
      throw new RetroError(
        `the backlog registry's labels.applyDone must be a non-empty string: ${file}`,
      )
    }
    applyDoneLabel = rawApplyDone.trim()
  }
  const rawCheckout = parsed.checkout
  const main = resolve(root)
  let automationRoot: string
  if (rawCheckout === undefined) {
    automationRoot = join(dirname(main), `${basename(main)}${AUTOMATION_CHECKOUT_SUFFIX}`)
  } else {
    if (typeof rawCheckout !== 'string' || rawCheckout.trim() === '') {
      throw new RetroError(`the backlog registry's checkout must be a non-empty string: ${file}`)
    }
    const configured = rawCheckout.trim()
    automationRoot = isAbsolute(configured) ? configured : resolve(root, configured)
  }
  return {
    applyDoneLabel,
    stateRoots: automationRoot === main ? [main] : [main, automationRoot],
  }
}

/** A confirmed implementation completion recorded in backlog state. */
interface RecordedCompletion {
  readonly at?: string
}

function latestTime(
  current: string | undefined,
  candidate: string | undefined,
): string | undefined {
  if (candidate === undefined || candidate === '') return current
  return current === undefined || candidate > current ? candidate : current
}

function recordCompletion(
  completions: Map<number, RecordedCompletion>,
  issue: number,
  at: string | undefined,
): void {
  const previous = completions.get(issue)
  const nextAt = latestTime(previous?.at, at)
  completions.set(issue, nextAt === undefined ? {} : { at: nextAt })
}

function backlogStateFile(file: string): Record<string, unknown> | undefined {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new RetroError(
      `the backlog state file is unreadable: ${file}; fix it before the publication`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new RetroError(
      `the backlog state file is not valid JSON: ${file}; fix it before the publication`,
    )
  }
  if (!isRecord(parsed)) {
    throw new RetroError(
      `the backlog state file is malformed: ${file}; fix it before the publication`,
    )
  }
  return parsed
}

function backlogStateDirectory(directory: string): string[] {
  try {
    return readdirSync(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new RetroError(
      `the backlog state directory is unreadable: ${directory}; fix it before the publication`,
    )
  }
}

/**
 * Confirmed implementation merges recorded by the backlog monitor. The monitor
 * writes the merge record before transitioning issue labels, so an interrupted
 * label update still counts as pending release.
 */
function recordedMergeCompletions(stateRoots: readonly string[]): Map<number, RecordedCompletion> {
  const completions = new Map<number, RecordedCompletion>()
  for (const root of stateRoots) {
    const directory = join(root, '.dsh', 'backlog', 'monitor')
    for (const name of backlogStateDirectory(directory)) {
      if (!name.endsWith('.json')) continue
      const record = backlogStateFile(join(directory, name))
      if (record === undefined) continue
      if (record.kind !== 'implementation' && record.archive === undefined) continue
      const mergedAt =
        typeof record.mergeConfirmedAt === 'string' && record.mergeConfirmedAt !== ''
          ? record.mergeConfirmedAt
          : typeof record.mergedAt === 'string' && record.mergedAt !== ''
            ? record.mergedAt
            : undefined
      if (mergedAt === undefined) continue
      const covered = Array.isArray(record.coveredIssues) ? record.coveredIssues : []
      for (const issue of covered) {
        if (typeof issue === 'number' && Number.isSafeInteger(issue) && issue > 0) {
          recordCompletion(completions, issue, mergedAt)
        }
      }
    }
  }
  return completions
}

/** Whether the issue binding recorded a completed apply stage. */
function recordedApplyCompletion(
  stateRoots: readonly string[],
  issue: number,
): RecordedCompletion | undefined {
  let found = false
  let at: string | undefined
  for (const root of stateRoots) {
    const file = join(root, '.dsh', 'backlog', 'issues', `${String(issue)}.json`)
    const record = backlogStateFile(file)
    if (record === undefined) continue
    const history = Array.isArray(record.stageHistory) ? record.stageHistory : []
    for (const entry of history) {
      if (!isRecord(entry) || entry.stage !== 'apply' || entry.status !== 'completed') continue
      found = true
      if (typeof entry.at === 'string') at = latestTime(at, entry.at)
    }
  }
  if (!found) return undefined
  return at === undefined ? {} : { at }
}

/** Public close/reopen and completion-label timing from one issue timeline. */
interface TimelineReleaseFacts {
  readonly releaseReopens: readonly string[]
  readonly labelAppliedAt?: string
}

function readTimelineReleaseFacts(
  command: Command,
  repository: string,
  issue: number,
  applyDoneLabel: string,
): TimelineReleaseFacts | undefined {
  const result = call(command, 'gh', [
    'api',
    '--paginate',
    '--slurp',
    `repos/${repository}/issues/${String(issue)}/timeline`,
  ])
  if (result.status !== 0) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    return undefined
  }
  if (!Array.isArray(parsed)) return undefined
  const events: unknown[] = []
  for (const page of parsed) {
    if (Array.isArray(page)) events.push(...page)
    else events.push(page)
  }
  if (events.length === 0) return undefined
  const comments: string[] = []
  const closes: string[] = []
  const reopens: string[] = []
  let labelAppliedAt: string | undefined
  for (const event of events) {
    if (!isRecord(event)) continue
    const at = typeof event.created_at === 'string' ? event.created_at : ''
    if (event.event === 'labeled') {
      const label =
        isRecord(event.label) && typeof event.label.name === 'string' ? event.label.name : ''
      if (label === applyDoneLabel && at !== '') labelAppliedAt = latestTime(labelAppliedAt, at)
      continue
    }
    if (event.event === 'closed' && at !== '') {
      if (event.state_reason === 'completed') closes.push(at)
      continue
    }
    if (event.event === 'reopened' && at !== '') {
      reopens.push(at)
      continue
    }
    if (
      event.event === 'commented' &&
      typeof event.body === 'string' &&
      at !== '' &&
      CLOSEOUT_MARKER.test(event.body)
    ) {
      comments.push(at)
    }
  }
  const releaseReopens: string[] = []
  for (const commentAt of comments) {
    const closedAt = closes.filter((at) => at > commentAt).sort()[0]
    if (closedAt === undefined) continue
    const reopenedAt = reopens.filter((at) => at > closedAt).sort()[0]
    if (reopenedAt !== undefined) releaseReopens.push(reopenedAt)
  }
  return {
    releaseReopens,
    ...(labelAppliedAt === undefined ? {} : { labelAppliedAt }),
  }
}

/** Whether an open issue still awaits backlog release closeout. */
function awaitingRelease(input: {
  readonly command: Command
  readonly repository: string
  readonly policy: PendingReleasePolicy
  readonly merges: ReadonlyMap<number, RecordedCompletion>
  readonly issue: Issue
}): boolean {
  const { command, repository, policy, merges, issue } = input
  const labelPresent = issue.labels.includes(policy.applyDoneLabel)
  const local = merges.get(issue.number) ?? recordedApplyCompletion(policy.stateRoots, issue.number)
  if (!labelPresent && local === undefined) return false
  const hasCloseoutMarker = issue.comments.some((comment) => CLOSEOUT_MARKER.test(comment))
  if (!hasCloseoutMarker) return true
  // With timeline history, a closeout marker proves release only after its
  // completed close and a later reopen. A completion newer than that release
  // (a later implementation merge) starts another pending-release period.
  const timeline = readTimelineReleaseFacts(
    command,
    repository,
    issue.number,
    policy.applyDoneLabel,
  )
  if (timeline === undefined) {
    // shortcut: when the timeline is unavailable, an open issue carrying a
    // closeout marker is treated as released; upgrade if a failed close must
    // stay excluded without GitHub timeline access.
    return false
  }
  const latestRelease = timeline.releaseReopens.slice().sort().at(-1)
  if (latestRelease === undefined) return true
  const completionAt = latestTime(local?.at, labelPresent ? timeline.labelAppliedAt : undefined)
  return completionAt !== undefined && completionAt > latestRelease
}

/**
 * Persist a validated plan as the saved recovery plan, atomically and only
 * while the publisher lock is held, so a rejected retry never replaces it.
 */
function persistPlan(file: string, text: string): string {
  mkdirSync(dirname(file), { recursive: true })
  // A per-call temp name: two publishers of one process must never share an
  // intermediate file, or one call's plan can be committed for another.
  const temporary = `${file}.${String(process.pid)}.${randomUUID()}.tmp`
  writeFileSync(temporary, text, 'utf8')
  renameSync(temporary, file)
  return file
}

/**
 * Read the saved recovery plan; a corrupted copy stops the publication before
 * any progress change. Removing it lets the next attempt record its own plan.
 */
function readRecoveryPlan(file: string): Plan {
  try {
    return parsePlan(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new RetroError(
      `the saved recovery plan is unusable: ${file} (${messageOf(error)}); remove it and rerun the collection`,
    )
  }
}

/**
 * The stable identity of the exact plan a publication applies. The plan's own
 * `processed` map is deliberately excluded: the publisher ignores it and
 * commits only the Host-written positions.
 */
export function planIdentity(plan: Plan): string {
  const identified = {
    window: plan.window,
    fullyObserved: plan.fullyObserved,
    candidates: plan.candidates,
    withheld: plan.withheld ?? [],
  }
  return createHash('sha256').update(JSON.stringify(identified)).digest('hex')
}

type CandidateField = 'title' | 'body' | 'comment' | 'match' | 'owningChange'

const CANDIDATE_FIELDS: readonly CandidateField[] = [
  'title',
  'body',
  'comment',
  'match',
  'owningChange',
]

interface PendingFold {
  readonly plan: Plan
  readonly sources: ReadonlyMap<string, Partial<Record<CandidateField, number>>>
  /** Index in the pending file, or entries.length for an incoming plan not yet stored. */
  readonly currentIndex: number
}

/**
 * Fold unverified submissions in arrival order. Later copies may correct
 * unverified content, but missing match, owningChange, or comment metadata
 * from earlier copies is retained. Field provenance lets a rejection remove
 * only the submission that introduced a conflicting value.
 */
function foldPendingSubmissions(
  entries: readonly PendingSubmission[],
  incoming: Plan,
  incomingText: string,
  window: { readonly from: string | null; readonly to: string },
): PendingFold {
  interface State {
    candidate: PlanCandidate
    sources: Partial<Record<CandidateField, number>>
  }
  let currentIndex = entries.length
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (
      entry !== undefined &&
      (entry.plan === incomingText || entry.plan.trim() === incomingText.trim())
    ) {
      currentIndex = index
      break
    }
  }
  const submissions: Array<{ readonly plan: Plan; readonly source: number }> = []
  entries.forEach((entry, index) => {
    try {
      const parsed = parsePlan(entry.plan)
      if (parsed.window.from === window.from && parsed.window.to === window.to) {
        submissions.push({ plan: parsed, source: index })
      }
    } catch {
      // A malformed unverified entry cannot replace the accepted recovery copy.
    }
  })
  if (currentIndex === entries.length) submissions.push({ plan: incoming, source: currentIndex })
  let fullyObserved = true
  const withheld = new Set<string>()
  const merged = new Map<string, State>()
  for (const submission of submissions) {
    fullyObserved = fullyObserved && submission.plan.fullyObserved
    for (const reason of submission.plan.withheld ?? []) withheld.add(reason)
    for (const candidate of submission.plan.candidates) {
      const previous = merged.get(candidate.key)
      const sources: Partial<Record<CandidateField, number>> = { ...(previous?.sources ?? {}) }
      for (const field of CANDIDATE_FIELDS) {
        if (candidate[field] !== undefined) sources[field] = submission.source
      }
      const title = candidate.title ?? previous?.candidate.title
      const body = candidate.body ?? previous?.candidate.body
      const comment = candidate.comment ?? previous?.candidate.comment
      const match = candidate.match ?? previous?.candidate.match
      const owningChange = candidate.owningChange ?? previous?.candidate.owningChange
      const creates = title !== undefined && body !== undefined
      if (!creates && comment === undefined) {
        throw new RetroError(
          `the pending retro submissions leave candidate ${candidate.key} with nothing to publish; the pending window is unchanged`,
        )
      }
      if ((match !== undefined || owningChange !== undefined) && comment === undefined) {
        throw new RetroError(
          `the pending retro submissions leave candidate ${candidate.key} matched without a comment; the pending window is unchanged`,
        )
      }
      merged.set(candidate.key, {
        candidate: {
          key: candidate.key,
          rank: candidate.rank,
          ...(title === undefined ? {} : { title }),
          ...(body === undefined ? {} : { body }),
          ...(comment === undefined ? {} : { comment }),
          ...(match === undefined ? {} : { match }),
          ...(owningChange === undefined ? {} : { owningChange }),
        },
        sources,
      })
    }
  }
  return {
    plan: {
      window: incoming.window,
      fullyObserved,
      candidates: [...merged.values()].map((entry) => entry.candidate),
      withheld: [...withheld],
    },
    sources: new Map([...merged].map(([key, state]) => [key, state.sources])),
    currentIndex,
  }
}

interface PendingConflict {
  readonly error: RetroError
  readonly source: number | undefined
}

/** Combine the folded pending overlay with the accepted plan, naming the source of a conflict. */
function combinePendingWithRecovery(
  recovery: Plan | undefined,
  fold: PendingFold,
): { readonly plan: Plan } | { readonly conflict: PendingConflict } {
  if (recovery === undefined) return { plan: fold.plan }
  const merged = new Map<string, PlanCandidate>()
  for (const candidate of recovery.candidates) merged.set(candidate.key, candidate)
  for (const [position, candidate] of fold.plan.candidates.entries()) {
    const saved = merged.get(candidate.key)
    if (saved === undefined) {
      merged.set(candidate.key, candidate)
      continue
    }
    const sources = fold.sources.get(candidate.key) ?? {}
    for (const field of CANDIDATE_FIELDS) {
      const savedValue = saved[field]
      const pendingValue = candidate[field]
      if (savedValue !== undefined && pendingValue !== undefined && savedValue !== pendingValue) {
        return {
          conflict: {
            source: sources[field],
            error: new RetroError(
              `the saved recovery plan and the re-collected plan disagree about the "${field}" of candidate #${String(position + 1)}; the publication is stopped with the pending window and both plans intact`,
            ),
          },
        }
      }
    }
    const title = candidate.title ?? saved.title
    const body = candidate.body ?? saved.body
    const comment = candidate.comment ?? saved.comment
    const match = candidate.match ?? saved.match
    const owningChange = candidate.owningChange ?? saved.owningChange
    const creates = title !== undefined && body !== undefined
    if (!creates && comment === undefined) {
      throw new RetroError(
        `the saved recovery plan and the re-collected plan leave candidate #${String(position + 1)} with nothing to publish; the publication is stopped with the pending window and both plans intact`,
      )
    }
    if ((match !== undefined || owningChange !== undefined) && comment === undefined) {
      throw new RetroError(
        `the saved recovery plan and the re-collected plan leave candidate #${String(position + 1)} matched without a comment; the publication is stopped with the pending window and both plans intact`,
      )
    }
    merged.set(candidate.key, {
      key: saved.key,
      rank: saved.rank,
      ...(title === undefined ? {} : { title }),
      ...(body === undefined ? {} : { body }),
      ...(comment === undefined ? {} : { comment }),
      ...(match === undefined ? {} : { match }),
      ...(owningChange === undefined ? {} : { owningChange }),
    })
  }
  return {
    plan: {
      window: fold.plan.window,
      fullyObserved: recovery.fullyObserved && fold.plan.fullyObserved,
      candidates: [...merged.values()],
      withheld: [...new Set([...(fold.plan.withheld ?? []), ...(recovery.withheld ?? [])])],
    },
  }
}

/** Read private progress; malformed state is reported, never silently reset. */
export function loadProgress(file: string): Progress {
  if (!existsSync(file)) return emptyProgress()
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw new RetroError(
      `the private progress is unreadable: ${file}; remove it to rebuild coverage from the retained corpus`,
    )
  }
  if (!isRecord(parsed)) {
    throw new RetroError(
      `the private progress is malformed: ${file}; remove it to rebuild coverage from the retained corpus`,
    )
  }
  const processed: Record<string, number> = {}
  if (isRecord(parsed.processed)) {
    for (const [session, seq] of Object.entries(parsed.processed)) {
      if (typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0) processed[session] = seq
    }
  }
  const quiet: Record<string, QuietState> = {}
  if (isRecord(parsed.quiet)) {
    for (const [issue, value] of Object.entries(parsed.quiet)) {
      if (!isRecord(value)) continue
      const windows = Array.isArray(value.windows)
        ? value.windows.filter((entry): entry is string => typeof entry === 'string')
        : []
      quiet[issue] = {
        windows,
        ...(typeof value.lastRecurrenceWindow === 'string'
          ? { lastRecurrenceWindow: value.lastRecurrenceWindow }
          : {}),
      }
    }
  }
  const pending = isRecord(parsed.pending) ? readPending(parsed.pending) : undefined
  const recentWindows = Array.isArray(parsed.recentWindows)
    ? parsed.recentWindows.flatMap((entry) => {
        if (!isRecord(entry)) return []
        const id = typeof entry.id === 'string' ? entry.id : undefined
        const to = typeof entry.to === 'string' ? entry.to : undefined
        if (id === undefined || to === undefined) return []
        return [
          {
            id,
            from: typeof entry.from === 'string' ? entry.from : null,
            to,
            fullyObserved: entry.fullyObserved === true,
            ...(typeof entry.plan === 'string' ? { plan: entry.plan } : {}),
            at: typeof entry.at === 'string' ? entry.at : '',
          },
        ]
      })
    : []
  return {
    version: 1,
    ...(typeof parsed.lastCutoff === 'string' ? { lastCutoff: parsed.lastCutoff } : {}),
    ...(pending === undefined ? {} : { pending }),
    ...(typeof parsed.cap === 'number' &&
    Number.isSafeInteger(parsed.cap) &&
    parsed.cap >= 1 &&
    parsed.cap <= MAX_CREATES
      ? { cap: parsed.cap }
      : {}),
    processed,
    quiet,
    recentWindows: recentWindows.slice(-RECENT_WINDOWS),
  }
}

function readPending(value: Record<string, unknown>): PendingWindow | undefined {
  if (typeof value.to !== 'string' || typeof value.id !== 'string') return undefined
  return {
    from: typeof value.from === 'string' ? value.from : null,
    to: value.to,
    id: value.id,
  }
}

/** Write private progress atomically. */
export function saveProgress(file: string, progress: Progress): void {
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.${String(process.pid)}.tmp`
  writeFileSync(temporary, `${JSON.stringify(progress, null, 2)}\n`, 'utf8')
  renameSync(temporary, file)
}

/** The stable id of one eligibility window. */
export function windowId(from: string | null, to: string): string {
  return `${from ?? 'start'}..${to}`
}

/**
 * Reuse the pending window on a retry, otherwise freeze `run time - 24 hours`
 * as the upper cutoff and the previous successful cutoff as the lower one.
 */
export function windowFor(progress: Progress, now: number): PendingWindow {
  if (progress.pending !== undefined) return progress.pending
  const to = new Date(now - IDLE_WINDOW_MS).toISOString()
  const from = progress.lastCutoff ?? null
  return { from, to, id: windowId(from, to) }
}

/**
 * Read the positions the evidence tool stored for this window. The file name is
 * derived from the window bounds, so only this window's file is read: another
 * pending window's unreadable file never blocks this publication. An absent
 * file means no sidecar was collected. Any other read error stops publication
 * before it records progress, so the plan and the positions file stay usable
 * for a retry.
 */
export function readStoredPositions(
  root: string,
  window: PendingWindow,
  read: PositionsReader = readPositionsText,
): StoredPositions {
  const file = resolve(root, PROGRESS_DIRECTORY, positionsFileName(window))
  let raw: string
  try {
    raw = read(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { processed: {} }
    throw new RetroError(
      `the stored evidence positions could not be read: ${file} (${messageOf(error)}); clear the cause and retry, the pending window and plan are unchanged`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new RetroError(
      `the stored evidence positions are unreadable: ${file}; rerun the evidence tool for this window`,
    )
  }
  if (!isRecord(parsed)) {
    throw new RetroError(
      `the stored evidence positions are malformed: ${file}; rerun the evidence tool for this window`,
    )
  }
  // The file name is derived from the bounds, so a different bound means another
  // writer replaced the file; never merge positions from another window.
  if (parsed.to !== window.to || (parsed.from ?? null) !== window.from) {
    throw new RetroError(
      `the stored evidence positions do not match window ${window.id}; rerun the evidence tool for this window`,
    )
  }
  if (!isRecord(parsed.processed)) {
    throw new RetroError(
      `the stored evidence positions are malformed: ${file}; rerun the evidence tool for this window`,
    )
  }
  const processed: Record<string, number> = {}
  for (const [session, seq] of Object.entries(parsed.processed)) {
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) {
      throw new RetroError(
        `the stored evidence positions are malformed: ${file}; rerun the evidence tool for this window`,
      )
    }
    processed[session] = seq
  }
  // An older position file carries no binding; the next publication binds it.
  let plan: string | undefined
  if (parsed.plan !== undefined) {
    if (typeof parsed.plan !== 'string' || !/^[0-9a-f]{64}$/u.test(parsed.plan)) {
      throw new RetroError(
        `the stored evidence positions are malformed: ${file}; rerun the evidence tool for this window`,
      )
    }
    plan = parsed.plan
  }
  if (parsed.incomplete !== undefined && typeof parsed.incomplete !== 'boolean') {
    throw new RetroError(
      `the stored evidence positions are malformed: ${file}; rerun the evidence tool for this window`,
    )
  }
  let accepted: StoredPositions['accepted']
  if (parsed.accepted !== undefined) {
    if (
      !isRecord(parsed.accepted) ||
      typeof parsed.accepted.plan !== 'string' ||
      !/^[0-9a-f]{64}$/u.test(parsed.accepted.plan) ||
      !isRecord(parsed.accepted.processed)
    ) {
      throw new RetroError(
        `the stored evidence positions are malformed: ${file}; rerun the evidence tool for this window`,
      )
    }
    const acceptedProcessed = positionMap(parsed.accepted.processed)
    if (acceptedProcessed === undefined) {
      throw new RetroError(
        `the stored evidence positions are malformed: ${file}; rerun the evidence tool for this window`,
      )
    }
    accepted = { plan: parsed.accepted.plan, processed: acceptedProcessed }
  }
  return {
    file,
    processed,
    ...(plan === undefined ? {} : { plan }),
    ...(accepted === undefined ? {} : { accepted }),
    ...(parsed.incomplete === true ? { incomplete: true } : {}),
  }
}

/**
 * Bind one window's stored positions to the exact plan a publication applies,
 * so a later attempt with a different plan cannot commit them.
 */
function stampPositions(
  file: string,
  window: PendingWindow,
  processed: Record<string, number>,
  plan: string,
): void {
  const temporary = `${file}.${String(process.pid)}.${randomUUID()}.tmp`
  writeFileSync(
    temporary,
    `${JSON.stringify(
      {
        from: window.from,
        to: window.to,
        processed,
        plan,
        accepted: { plan, processed },
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
  renameSync(temporary, file)
}

/** One publisher at a time per checkout. */
function acquireLock(root: string, now: number): string {
  const file = lockFile(root)
  mkdirSync(dirname(file), { recursive: true })
  try {
    const descriptor = openSync(file, 'wx')
    writeFileSync(descriptor, `${JSON.stringify({ pid: process.pid, at: now })}\n`)
    closeSync(descriptor)
    return file
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw new RetroError(`cannot create the publisher lock ${file}: ${messageOf(error)}`)
    }
    throw new RetroError(
      `another publisher holds the lock ${file}; wait for it to finish, or after confirming no publisher is running remove that file and retry`,
    )
  }
}

/**
 * Wait for the durable cross-process publisher lock. A second Host or process
 * serializes its staging and publication behind the first instead of replacing
 * the shared recovery plan.
 */
export async function acquirePublisherLock(
  root: string,
  now: number,
  waitMs = 30_000,
): Promise<string> {
  const deadline = Date.now() + waitMs
  for (;;) {
    try {
      return acquireLock(root, now)
    } catch (error) {
      if (
        !(error instanceof RetroError) ||
        !/another publisher holds the lock/u.test(error.message) ||
        Date.now() >= deadline
      ) {
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 15))
    }
  }
}

/** Remove the publisher lock this run owns; a replaced lock belongs to another run. */
export function releaseLock(lock: string): void {
  try {
    const value: unknown = JSON.parse(readFileSync(lock, 'utf8'))
    const owner = isRecord(value) ? value.pid : undefined
    // Remove only the lock this publisher owns; a replaced lock belongs to another run.
    if (owner === undefined || owner === process.pid) unlinkSync(lock)
  } catch {
    // A missing lock means the owned lock file was already removed.
  }
}

/** Run one synchronously bounded operation while holding the single-publisher lock. */
function withLock<T>(root: string, now: number, run: () => T): T {
  const lock = acquireLock(root, now)
  try {
    return run()
  } finally {
    releaseLock(lock)
  }
}

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

/** Public preflight facts. */
export interface Prerequisites {
  readonly window: PendingWindow
  readonly firstRun: boolean
  readonly pending: boolean
  readonly processed: Readonly<Record<string, number>>
  /** The checkout's own repository; every read and write targets it. */
  readonly repository: string
}

/** One preflight failure and its one-line remedy. */
export type PreflightResult =
  | { ok: true; prerequisites: Prerequisites }
  | { ok: false; remedy: string }

/** One failed prerequisite check. */
type CheckResult = { ok: true; repository: string } | { ok: false; remedy: string }

const NO_OPENSPEC_ROOT_REMEDY =
  'no OpenSpec root: run `openspec init --tools none` in the checkout, then rerun the retrospective.'

/** The repository the checkout reports; no slug is hardcoded. */
function repositoryOf(command: Command): CheckResult {
  const repo = call(command, 'gh', ['repo', 'view', '--json', 'nameWithOwner'])
  if (repo.status !== 0) {
    return {
      ok: false,
      remedy: `repository identity: run this from the checkout with a working gh CLI (${detailOf(repo)})`,
    }
  }
  let nameWithOwner = ''
  try {
    const parsed: unknown = JSON.parse(repo.stdout)
    if (isRecord(parsed) && typeof parsed.nameWithOwner === 'string') {
      nameWithOwner = parsed.nameWithOwner
    }
  } catch {
    // A malformed identity response is a preflight failure, reported below.
  }
  if (!/^[^/\s]+\/[^/\s]+$/u.test(nameWithOwner)) {
    return {
      ok: false,
      remedy:
        'repository identity: `gh repo view --json nameWithOwner` reported no repository; run it in the checkout and retry',
    }
  }
  return { ok: true, repository: nameWithOwner }
}

/** Verify the repository identity, authentication, OpenSpec root, and labels. */
function checkPrerequisites(command: Command): CheckResult {
  const identity = repositoryOf(command)
  if (identity.ok === false) return identity
  if (call(command, 'gh', ['auth', 'status']).status !== 0) {
    return {
      ok: false,
      remedy: 'gh is not authenticated: run `gh auth login`, then rerun the retrospective.',
    }
  }
  const changes = call(command, 'openspec', ['list', '--json'])
  let listed: Record<string, unknown> | undefined
  try {
    const parsed: unknown = JSON.parse(changes.stdout)
    if (isRecord(parsed)) listed = parsed
  } catch {
    listed = undefined
  }
  if (changes.status !== 0) {
    // The CLI itself reports a missing root with a null root on a non-zero exit.
    if (listed !== undefined && listed.root === null) {
      return { ok: false, remedy: NO_OPENSPEC_ROOT_REMEDY }
    }
    return {
      ok: false,
      remedy: `the OpenSpec CLI could not run: install it with \`npm install -g @fission-ai/openspec\`, then rerun the retrospective (${detailOf(changes)})`,
    }
  }
  if (listed === undefined) {
    return {
      ok: false,
      remedy: `openspec list returned unreadable output: run \`openspec list --json\` in the checkout and fix the CLI before retrying (${detailOf(changes)})`,
    }
  }
  if (listed.root === null || listed.root === undefined) {
    return { ok: false, remedy: NO_OPENSPEC_ROOT_REMEDY }
  }
  const labels = call(command, 'gh', ['label', 'list', '--limit', '500', '--json', 'name'])
  let present = new Set<string>()
  if (labels.status === 0) {
    try {
      const parsed: unknown = JSON.parse(labels.stdout)
      if (Array.isArray(parsed)) {
        present = new Set(
          parsed.flatMap((entry) =>
            isRecord(entry) && typeof entry.name === 'string' ? [entry.name] : [],
          ),
        )
      }
    } catch {
      present = new Set()
    }
  }
  const missing = REQUIRED_LABELS.filter((label) => !present.has(label))
  if (missing.length > 0) {
    return {
      ok: false,
      remedy: `missing retro labels (${missing.join(', ')}): create each with \`gh label create <name> --description "Session retrospective"\`, then rerun the retrospective.`,
    }
  }
  return { ok: true, repository: identity.repository }
}

/**
 * Read the private progress once and freeze its pending window. The caller holds
 * the publisher lock, so no publish can change the progress between the read and
 * the write.
 */
function freezeWindow(
  root: string,
  now: number,
): { window: PendingWindow; progress: Progress; pending: boolean } {
  const file = progressFile(root)
  const progress = loadProgress(file)
  const window = windowFor(progress, now)
  const pending = progress.pending !== undefined
  let changed = false
  if (!pending) {
    progress.pending = window
    changed = true
  }
  // The cap belongs to the run that froze the window; a retry uses the same
  // cap even when the owner edits the registry before it publishes.
  if (!pending || progress.cap === undefined) {
    progress.cap = retroJobCap(root)
    changed = true
  }
  if (changed) {
    saveProgress(file, progress)
  }
  return { window, progress, pending }
}

/** Verify the prerequisites and freeze the window under the publisher lock. */
export function preflight(command: Command, root: string, now: number): PreflightResult {
  const check = checkPrerequisites(command)
  if (check.ok === false) return check
  return withLock(root, now, () => {
    const { window, progress, pending } = freezeWindow(root, now)
    return {
      ok: true as const,
      prerequisites: {
        window,
        firstRun: window.from === null,
        pending,
        processed: { ...progress.processed },
        repository: check.repository,
      },
    }
  })
}

// ---------------------------------------------------------------------------
// Inventory and active changes
// ---------------------------------------------------------------------------

/** One issue with the fields publication reads. */
export interface Issue {
  readonly number: number
  readonly title: string
  readonly state: 'open' | 'closed'
  readonly labels: readonly string[]
  readonly body: string
  readonly comments: readonly string[]
}

/** The whole issue corpus. */
export interface Inventory {
  readonly issues: readonly Issue[]
}

function parseIssueView(text: string): Issue {
  const parsed: unknown = JSON.parse(text)
  if (!isRecord(parsed)) throw new RetroError('gh issue view returned a non-object')
  const number = parsed.number
  if (typeof number !== 'number' || !Number.isSafeInteger(number)) {
    throw new RetroError('gh issue view returned no issue number')
  }
  const labels = Array.isArray(parsed.labels)
    ? parsed.labels.flatMap((label) =>
        isRecord(label) && typeof label.name === 'string' ? [label.name] : [],
      )
    : []
  const comments = Array.isArray(parsed.comments)
    ? parsed.comments.flatMap((comment) =>
        isRecord(comment) && typeof comment.body === 'string' ? [comment.body] : [],
      )
    : []
  const state = typeof parsed.state === 'string' ? parsed.state.toUpperCase() : 'OPEN'
  return {
    number,
    title: typeof parsed.title === 'string' ? parsed.title : '',
    state: state === 'CLOSED' ? 'closed' : 'open',
    labels,
    body: typeof parsed.body === 'string' ? parsed.body : '',
    comments,
  }
}

/** Read one issue with its comments; every mutation reads this snapshot. */
export function readIssue(command: Command, number: number): Issue {
  return parseIssueView(
    gh(
      command,
      'issue',
      'view',
      String(number),
      '--json',
      'number,title,state,labels,body,comments',
    ),
  )
}

/**
 * Read the complete open-and-closed inventory, including issues without
 * `retro`, one page at a time so a long history never crosses one process's
 * output buffer. A page that cannot be listed or an issue that cannot be
 * viewed makes the whole inventory incomplete, so no create is allowed.
 */
export function readInventory(command: Command, repository: string): Inventory {
  const numbers: number[] = []
  const seen = new Set<number>()
  for (let page = 1; ; page += 1) {
    if (page > MAX_INVENTORY_PAGES) {
      throw new RetroError(
        `inventory is incomplete: more than ${String(MAX_INVENTORY_PAGES)} issue pages; check gh auth and retry`,
      )
    }
    const query = `repos/${repository}/issues?state=all&per_page=${String(INVENTORY_PER_PAGE)}&sort=created&direction=asc&page=${String(page)}`
    // Only the number and the pull-request flag are needed here; the body of
    // every issue is read one at a time below.
    const result = call(command, 'gh', ['api', '--jq', '[.[] | {number, pull_request}]', query])
    if (result.status !== 0) {
      throw new RetroError(
        `inventory is incomplete: ${detailOf(result)}; check gh auth and retry`,
        1,
      )
    }
    let entries: unknown
    try {
      entries = JSON.parse(result.stdout)
    } catch {
      throw new RetroError('inventory is incomplete: one issue page is not valid JSON')
    }
    if (!Array.isArray(entries)) {
      throw new RetroError('inventory is incomplete: one issue page is not a list')
    }
    for (const entry of entries) {
      if (!isRecord(entry) || typeof entry.number !== 'number') {
        throw new RetroError('inventory is incomplete: one issue page lacks issue numbers')
      }
      // The issues endpoint also lists pull requests; jq reports their
      // `pull_request` object and an issue's null.
      if (entry.pull_request !== undefined && entry.pull_request !== null) continue
      if (seen.has(entry.number)) continue
      seen.add(entry.number)
      numbers.push(entry.number)
    }
    if (entries.length < INVENTORY_PER_PAGE) break
  }
  const issues = numbers.map((number) => {
    try {
      return readIssue(command, number)
    } catch (error) {
      throw new RetroError(
        `inventory is incomplete: issue #${String(number)} could not be read (${messageOf(error)})`,
      )
    }
  })
  return { issues }
}

/** One active change's declared ownership and scope. */
export interface ActiveChange {
  readonly name: string
  readonly fixes: readonly number[]
  readonly scope: readonly string[]
}

/** Read active changes, their `Fixes #<n>` lines, and the paths their tasks name. */
export function readActiveChanges(command: Command, root: string): readonly ActiveChange[] {
  const result = call(command, 'openspec', ['list', '--json'])
  let parsed: unknown
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    parsed = undefined
  }
  // The CLI reports a missing root as a null root, with or without a zero exit;
  // every other non-zero exit is a CLI launch or execution failure.
  if (isRecord(parsed) && parsed.root === null) {
    throw new RetroError(NO_OPENSPEC_ROOT_REMEDY, 2)
  }
  if (result.status !== 0) {
    throw new RetroError(`active changes are unreadable: ${detailOf(result)}`, 2)
  }
  if (!isRecord(parsed) || parsed.root === undefined) {
    throw new RetroError('active changes are unreadable: openspec list is not valid JSON', 2)
  }
  const listed = Array.isArray(parsed.changes) ? parsed.changes : []
  const changes: ActiveChange[] = []
  for (const entry of listed) {
    if (!isRecord(entry) || typeof entry.name !== 'string') continue
    const directory = join(root, 'openspec', 'changes', entry.name)
    let proposal: string
    try {
      proposal = readFileSync(join(directory, 'proposal.md'), 'utf8')
    } catch {
      throw new RetroError(
        `active-change ownership is unreadable: openspec/changes/${entry.name}/proposal.md could not be read`,
      )
    }
    let tasks = ''
    try {
      tasks = readFileSync(join(directory, 'tasks.md'), 'utf8')
    } catch {
      // A change without tasks still owns its Fixes lines.
    }
    changes.push({ name: entry.name, fixes: parseFixes(proposal), scope: taskScope(tasks) })
  }
  return changes
}

/** Repository-relative paths a tasks file names in code spans. */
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

/** Every tracked path, used to reject an untracked reference. */
export function readTrackedFiles(command: Command): Set<string> {
  const result = call(command, 'git', ['ls-files'])
  if (result.status !== 0) {
    throw new RetroError(`cannot read the tracked file list: ${detailOf(result)}`)
  }
  return new Set(
    result.stdout
      .split(/\r?\n/u)
      .map((line) => line.trim().replaceAll('\\', '/'))
      .filter((line) => line !== ''),
  )
}

// ---------------------------------------------------------------------------
// Sanitizer
// ---------------------------------------------------------------------------

/** Why one public content candidate is rejected; never the rejected value. */
export interface SanitizerIssue {
  readonly rule: string
}

/** Inputs that make a path and a repository reference trackable. */
export interface SanitizeOptions {
  readonly tracked: ReadonlySet<string>
  /** The checkout's own repository; its owner/name pair is not foreign. */
  readonly repository: string
}

const SAFE_SLASH_PAIRS = new Set([
  'and/or',
  'either/or',
  'he/she',
  'input/output',
  'yes/no',
  'on/off',
  'tcp/ip',
  'ci/cd',
])

const KNOWN_PATH_ROOT =
  /^(?:packages|scripts|docs|openspec|market|\.github|\.githooks|\.agents|node_modules)\//u
const KNOWN_FILE_EXTENSION =
  /\.(?:ts|tsx|js|mjs|cjs|json|yml|yaml|md|svg|ps1|txt|lock|toml|css|html)$/iu
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu
/** A Markdown blockquote line; quoted session text with no public provenance. */
const BLOCKQUOTE = /^\s{0,3}>/mu
/** A plain HTML tag (`<summary>`, `</summary>`); its slash is markup, not a path. */
const HTML_TAG = /^<\/?[A-Za-z][A-Za-z0-9-]*>$/u
/** A paired quotation (straight, curly, or guillemet), wherever it appears. */
const QUOTED_SPEECH = /"[^"]*"|“[^”]*”|«[^»]*»/u
/** GitHub token and authorization-header values. */
const TOKEN_VALUE =
  /\b(?:ghp_|gho_|ghu_|ghs_|github_pat_|sk-)[A-Za-z0-9_-]{8,}|\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/iu
/** A credential field assignment in JSON (`"password": "..."`) or in prose (`password: ...`). */
const CREDENTIAL_VALUE =
  /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|token|secret|password|passwd)\b["']?\s*[:=]\s*["']?[^\s"',;]{1,}/iu
/**
 * An absolute path, with the markup or sentence boundary that may precede it.
 * A closing HTML tag's slash (`</summary>`) is markup, not a rooted Unix path.
 */
const ABSOLUTE_PATH =
  /(?:^|[\s`([{"'>])(?:[A-Za-z]:[\\/]|~[\\/]|\/(?=[A-Za-z0-9._~-]))|<[A-Za-z]:[\\/]/u
/**
 * A Markdown inline-link destination in angle brackets. The brackets are link
 * syntax, not an HTML tag, so the address itself is checked for an absolute
 * path; a closing tag (`</summary>`) is not a destination.
 */
const MARKDOWN_LINK_DESTINATION = /\]\(\s*<([^>\n]*)>/gu
/** A `..` path segment, with the markup or sentence boundary that may precede it. */
const PATH_TRAVERSAL = /(?:^|[\s`([{"'<>\\/])\.\.(?:[\\/]|$)/u
/**
 * Root-level file names in ordinary Markdown: one extension, no slash. Segments
 * between the first character and the extension must be non-empty, so a double
 * dot (`start..2026`) is a window marker, not a file. A one-letter extension is
 * a file too (`scratch.c`); only a trailing letter extension is matched that
 * way, so a version (`v2.0.0`) is not a file name.
 */
const ROOT_FILE =
  /(?<![A-Za-z0-9_.@:/+-])([A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*\.[A-Za-z](?![A-Za-z0-9])|[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*\.[A-Za-z0-9]{2,})/gu
/** Latin abbreviations whose final segment is not a one-letter file extension. */
const ABBREVIATIONS = new Set(['e.g', 'i.e'])
/** A package manifest field path (`engines.node`) names configuration, not a file. */
const MANIFEST_FIELD = /^engines\.[A-Za-z][A-Za-z0-9_-]*$/u
/** A Markdown inline-link destination; a manifest-looking name here is still a path. */
const MARKDOWN_LINK_TARGET = /\]\(\s*<?([^)\s>]+)>?/gu
/** Runtime names that end in a file extension but name no repository file. */
const PRODUCT_NAMES = new Set(['node.js'])

/** Index a tracked file set for path and directory lookups. */
function trackedIndex(tracked: ReadonlySet<string>): {
  files: ReadonlySet<string>
  directories: ReadonlySet<string>
} {
  const directories = new Set<string>()
  for (const path of tracked) {
    const parts = path.split('/')
    for (let index = 1; index < parts.length; index += 1) {
      directories.add(parts.slice(0, index).join('/'))
    }
  }
  return { files: tracked, directories }
}

function trackedToken(value: string): string {
  return value.replace(/[),.;:!?]+$/u, '').replace(/\/+$/u, '')
}

function isTrackedReference(value: string, index: ReturnType<typeof trackedIndex>): boolean {
  const token = trackedToken(value)
  return index.files.has(token) || index.directories.has(token)
}

/** Whether the content carries an absolute path, including a Markdown link address. */
function hasAbsolutePath(content: string): boolean {
  if (ABSOLUTE_PATH.test(content)) return true
  for (const match of content.matchAll(MARKDOWN_LINK_DESTINATION)) {
    if (/^(?:[A-Za-z]:[\\/]|~[\\/]|\/)/u.test((match[1] ?? '').trim())) return true
  }
  return false
}

/** The contents of every inline code span; markup is where a path usually hides. */
function inlineCode(content: string): string[] {
  return [...content.matchAll(/`([^`\n]+)`/gu)].map((match) => (match[1] ?? '').trim())
}

/**
 * A code span that refers to a file or directory rather than to a command,
 * flag, or URL. Path separators and a known file extension are the evidence.
 */
function isFileReference(value: string): boolean {
  if (value === '' || /\s/u.test(value) || value.includes('://')) return false
  if (HTML_TAG.test(value)) return false
  return KNOWN_PATH_ROOT.test(value) || KNOWN_FILE_EXTENSION.test(value) || value.includes('/')
}

/**
 * Validate the exact public content before it reaches `gh`. The machine-path
 * and secret scanners are the repository's own; the remaining rules cover
 * session identifiers, any quote with unverified provenance, credentials in
 * JSON or prose, absolute and traversing paths (also inside inline code),
 * untracked file references, and foreign project names. Only the failing rule
 * is returned, never the value.
 */
export function sanitizePublic(content: string, options: SanitizeOptions): SanitizerIssue[] {
  const issues = new Set<string>()
  if (content.trim() === '') issues.add('empty content')
  for (const problem of scanMachinePathProblems(content)) {
    const kind = problem.split(':')[0] ?? 'machine path'
    issues.add(`machine path (${kind.trim()})`)
  }
  for (const problem of scanSecretProblems(SANITIZER_FILE, content)) {
    const kind = problem.includes('private key') ? 'private key material' : 'credential file name'
    issues.add(`credential (${kind})`)
  }
  if (UUID.test(content) || /\bsession[_-]?id\s*[:=]\s*\S/iu.test(content)) {
    issues.add('session identifier')
  }
  // A quote is quoted session text with no verifiable public provenance. A
  // blockquote is only one placement; a short reply quoted inside an ordinary
  // sentence is rejected too.
  if (BLOCKQUOTE.test(content) || QUOTED_SPEECH.test(content)) {
    issues.add('session quote (unverified provenance)')
  }
  if (TOKEN_VALUE.test(content) || CREDENTIAL_VALUE.test(content)) {
    issues.add('credential or token value')
  }
  if (hasAbsolutePath(content)) issues.add('absolute path')
  if (PATH_TRAVERSAL.test(content)) issues.add('path traversal')

  const index = trackedIndex(options.tracked)
  for (const span of inlineCode(content)) {
    if (/^(?:[A-Za-z]:[\\/]|~[\\/]|\/)/u.test(span) && !HTML_TAG.test(span)) {
      issues.add('absolute path')
      continue
    }
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/u.test(span)) {
      issues.add('path traversal')
      continue
    }
    if (
      isFileReference(span) &&
      span !== options.repository &&
      !SAFE_SLASH_PAIRS.has(span.toLowerCase()) &&
      !isTrackedReference(span, index)
    ) {
      issues.add('untracked path reference')
    }
  }
  // A relative Markdown link target is a repository reference whatever it is
  // called: `[table](engines.csv)` names a file as much as `engines.csv` does.
  for (const match of content.matchAll(MARKDOWN_LINK_TARGET)) {
    const target = (match[1] ?? '').trim()
    if (target === '' || target.startsWith('#')) continue
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/u.test(target) || target.startsWith('//')) continue
    const path = target.split(/[?#]/u)[0] ?? ''
    // Absolute and traversing destinations fail their own rules above.
    if (path === '' || /^(?:[\\/]|~[\\/]|[A-Za-z]:[\\/])/u.test(path)) continue
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/u.test(path)) continue
    if (!isTrackedReference(path, index)) issues.add('untracked path reference')
  }
  const tokenPattern = /(?<![A-Za-z0-9_.@:/+-])([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)/gu
  for (const match of content.matchAll(tokenPattern)) {
    const token = match[1] ?? ''
    if (token === '' || isTrackedReference(token, index)) continue
    if (token === options.repository) continue
    const safePair = SAFE_SLASH_PAIRS.has(token.toLowerCase())
    if (safePair) continue
    const [left = '', right = ''] = token.split('/')
    const hasLetter = /[A-Za-z]/u.test(left) || /[A-Za-z]/u.test(right)
    if (!hasLetter) continue
    if (
      KNOWN_PATH_ROOT.test(token) ||
      KNOWN_FILE_EXTENSION.test(token) ||
      token.split('/').length > 2
    ) {
      issues.add('untracked path reference')
      continue
    }
    // One slash with a word on each side is an owner/repository reference; the
    // only allowed one is this repository, checked above. Underscores are
    // repository-name characters too, so a foreign pair may carry them.
    if (
      /^[A-Za-z][A-Za-z0-9_-]*$/u.test(left) &&
      /^[A-Za-z][A-Za-z0-9._-]*$/u.test(right) &&
      !KNOWN_FILE_EXTENSION.test(token)
    ) {
      issues.add('foreign project name')
    }
  }
  // A GitHub URL puts the owner/repository pair after a slash, which the token
  // lookbehind above excludes; a foreign pair there must still be rejected.
  for (const match of content.matchAll(
    /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/giu,
  )) {
    const owner = match[1] ?? ''
    const repository = (match[2] ?? '').replace(/\.git$/u, '')
    if (`${owner}/${repository}`.toLowerCase() === options.repository.toLowerCase()) continue
    issues.add('foreign project name')
  }
  // A bare root-level file name in ordinary Markdown is a reference too. Every
  // recognized name is checked against Git, whatever its extension: a
  // `retro-notes.csv` is as public as a `.md` one. A manifest field and a Latin
  // abbreviation are not file names.
  for (const match of content.matchAll(ROOT_FILE)) {
    const token = trackedToken(match[1] ?? '')
    if (token === '') continue
    if (
      PRODUCT_NAMES.has(token.toLowerCase()) ||
      ABBREVIATIONS.has(token.toLowerCase()) ||
      MANIFEST_FIELD.test(token) ||
      isTrackedReference(token, index)
    ) {
      continue
    }
    issues.add('untracked path reference')
  }
  return [...issues]
    .map((rule) => ({ rule }))
    .sort((left, right) => left.rule.localeCompare(right.rule))
}

/** Throw when public content fails the sanitizer; the diagnostic names only the rule. */
function requirePublicContent(content: string, options: SanitizeOptions, subject: string): void {
  const issues = sanitizePublic(content, options)
  if (issues.length === 0) return
  throw new RetroError(
    `${subject} rejected by the publication sanitizer: ${issues.map((issue) => issue.rule).join('; ')}`,
  )
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

/** One candidate the synthesis proposes. */
export interface PlanCandidate {
  readonly key: string
  readonly rank: number
  readonly title?: string
  readonly body?: string
  readonly comment?: string
  readonly match?: number
  readonly owningChange?: string
}

/** The exact plan the synthesis writes for one window. */
export interface Plan {
  readonly window: { readonly from: string | null; readonly to: string }
  readonly fullyObserved: boolean
  readonly processed?: Readonly<Record<string, number>>
  readonly candidates: readonly PlanCandidate[]
  readonly withheld?: readonly string[]
}

function optionalString(record: Record<string, unknown>, field: string): string | undefined {
  const value = record[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new RetroError(`the plan's "${field}" must be a non-empty string`)
  }
  return value
}

/** Validate the plan shape; malformed content never reaches a public write. */
export function parsePlan(text: string): Plan {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new RetroError('the plan is not valid JSON')
  }
  if (!isRecord(parsed)) throw new RetroError('the plan must be a JSON object')
  if (!isRecord(parsed.window)) throw new RetroError('the plan needs a "window" object')
  const from = parsed.window.from ?? null
  if (from !== null && typeof from !== 'string') {
    throw new RetroError('the plan\'s "window.from" must be a string or null')
  }
  const to = parsed.window.to
  if (typeof to !== 'string' || to.trim() === '') {
    throw new RetroError('the plan\'s "window.to" must be a non-empty string')
  }
  if (typeof parsed.fullyObserved !== 'boolean') {
    throw new RetroError('the plan needs a boolean "fullyObserved"')
  }
  if (!Array.isArray(parsed.candidates)) {
    throw new RetroError('the plan needs a "candidates" list')
  }
  const candidates: PlanCandidate[] = []
  const keys = new Set<string>()
  for (const [position, entry] of parsed.candidates.entries()) {
    // Diagnostics identify a candidate by its plan position or a schema field,
    // never by its key: a key is candidate text too.
    const label = `candidate #${String(position + 1)}`
    if (!isRecord(entry)) throw new RetroError(`${label} must be an object`)
    const key = optionalString(entry, 'key')
    if (key === undefined || !/^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/u.test(key)) {
      throw new RetroError(`${label} needs a stable "key" of 8-80 safe characters`)
    }
    if (keys.has(key)) throw new RetroError(`the plan repeats a candidate key at ${label}`)
    keys.add(key)
    const rank = entry.rank
    if (typeof rank !== 'number' || !Number.isSafeInteger(rank) || rank < 1) {
      throw new RetroError(`${label} needs a positive integer "rank"`)
    }
    const match = entry.match
    if (
      match !== undefined &&
      (typeof match !== 'number' || !Number.isSafeInteger(match) || match < 1)
    ) {
      throw new RetroError(`${label} has an invalid "match" issue number`)
    }
    const candidate: PlanCandidate = {
      key,
      rank,
      ...(optionalString(entry, 'title') === undefined
        ? {}
        : { title: optionalString(entry, 'title') }),
      ...(optionalString(entry, 'body') === undefined
        ? {}
        : { body: optionalString(entry, 'body') }),
      ...(optionalString(entry, 'comment') === undefined
        ? {}
        : { comment: optionalString(entry, 'comment') }),
      ...(match === undefined ? {} : { match }),
      ...(optionalString(entry, 'owningChange') === undefined
        ? {}
        : { owningChange: optionalString(entry, 'owningChange') }),
    }
    const creates = candidate.title !== undefined && candidate.body !== undefined
    const updates = candidate.comment !== undefined
    if (!creates && !updates) {
      throw new RetroError(
        `${label} needs a title and body for a create, or a comment for an existing issue`,
      )
    }
    if ((candidate.match !== undefined || candidate.owningChange !== undefined) && !updates) {
      throw new RetroError(`${label} matches existing work and needs a "comment"`)
    }
    candidates.push(candidate)
  }
  const processed: Record<string, number> = {}
  if (parsed.processed !== undefined) {
    if (!isRecord(parsed.processed))
      throw new RetroError('the plan\'s "processed" must be an object')
    for (const [session, seq] of Object.entries(parsed.processed)) {
      if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) {
        throw new RetroError('every "processed" value must be a non-negative integer')
      }
      processed[session] = seq
    }
  }
  const withheld = Array.isArray(parsed.withheld)
    ? parsed.withheld.filter((entry): entry is string => typeof entry === 'string')
    : []
  return {
    window: { from, to },
    fullyObserved: parsed.fullyObserved,
    ...(parsed.processed === undefined ? {} : { processed }),
    candidates,
    withheld,
  }
}

// ---------------------------------------------------------------------------
// Markers
// ---------------------------------------------------------------------------

const KEY_MARKER = /<!-- dsh-studio:retro-key=([A-Za-z0-9._-]+) -->/gu
const WINDOW_MARKER = /<!-- dsh-studio:retro-window=([^\s>]+) -->/gu

/** The hidden stable key marker. */
export function keyMarker(key: string): string {
  return `<!-- dsh-studio:retro-key=${key} -->`
}

/** The hidden observation-window marker. */
export function windowMarker(id: string): string {
  return `<!-- dsh-studio:retro-window=${id} -->`
}

function markerValues(content: string, pattern: RegExp): string[] {
  return [...content.matchAll(new RegExp(pattern.source, pattern.flags))].map(
    (match) => match[1] ?? '',
  )
}

/** Every issue text block that a marker or comment lookup reads. */
function issueTexts(issue: Issue): string[] {
  return [issue.body, ...issue.comments]
}

/** The stable keys an issue already carries, from its body and comments. */
function issueKeys(issue: Issue): Set<string> {
  const keys = new Set<string>()
  for (const text of issueTexts(issue)) {
    for (const key of markerValues(text, KEY_MARKER)) keys.add(key)
  }
  return keys
}

/** The exact generated close text; a mere mention of `retro:one-off` is not a close. */
const ONE_OFF_CLOSE = [
  'No recurrence in four consecutive fully observed retrospective windows. Closing as a one-off; a later recurrence reopens this issue with the new evidence.',
  '',
  'retro:one-off',
].join('\n')

/** Whether one comment is the script's quiet-window close, not an observation. */
function isLifecycleComment(text: string): boolean {
  return normalizedContent(text).includes(ONE_OFF_CLOSE)
}

/**
 * Distinct observation windows an issue already carries. A close comment's
 * window marker records that the issue was quiet; it must never raise the
 * recurrence labels as if the idea had been observed again.
 */
function issueWindows(issue: Issue): Set<string> {
  const windows = new Set<string>()
  for (const id of markerValues(issue.body, WINDOW_MARKER)) windows.add(id)
  for (const comment of issue.comments) {
    if (isLifecycleComment(comment)) continue
    for (const id of markerValues(comment, WINDOW_MARKER)) windows.add(id)
  }
  return windows
}

/** The priority labels earned by a number of distinct windows. */
function priorityLabels(windows: number): string[] {
  const labels = ['retro']
  if (windows >= 2) labels.push('retro:repeat')
  if (windows >= 3) labels.push('retro:hot')
  return labels
}

/** Append the hidden markers to one public content block. */
function withMarkers(content: string, key: string, window: string): string {
  return `${content.trimEnd()}\n\n${keyMarker(key)}\n${windowMarker(window)}\n`
}

/** Append only the window marker to a script-generated lifecycle comment. */
function withWindowMarker(content: string, window: string): string {
  return `${content.trimEnd()}\n\n${windowMarker(window)}\n`
}

// ---------------------------------------------------------------------------
// Publication
// ---------------------------------------------------------------------------

/** What one publication performed. */
export interface PublishResult {
  readonly window: PendingWindow
  readonly fullyObserved: boolean
  readonly created: readonly number[]
  readonly commented: readonly number[]
  readonly labeled: ReadonlyArray<{ issue: number; labels: readonly string[] }>
  readonly reopened: readonly number[]
  readonly closed: readonly number[]
  readonly reconciled: readonly number[]
  readonly withheld: ReadonlyArray<{ key?: string; reason: string }>
  readonly quiet: Readonly<Record<string, readonly string[]>>
}

/** Inputs for one publication. */
export interface PublishOptions {
  readonly root: string
  readonly planFile: string
  readonly command: Command
  readonly now: number
  /** Overrides the stored-positions reader; tests inject a read failure. */
  readonly readPositionsFile?: PositionsReader
  /** The caller already owns the durable publisher lock. */
  readonly lockHeld?: boolean
}

interface PublishState {
  readonly progress: Progress
  readonly window: PendingWindow
  readonly tracked: ReadonlySet<string>
  readonly repository: string
  readonly inventory: readonly Issue[]
  readonly changes: readonly ActiveChange[]
  readonly plan: Plan
  readonly created: number[]
  readonly commented: number[]
  readonly labeled: Array<{ issue: number; labels: readonly string[] }>
  readonly reopened: number[]
  readonly closed: number[]
  readonly reconciled: number[]
  readonly withheld: Array<{ key?: string; reason: string }>
  readonly touched: Set<number>
}

function ensureLabels(
  command: Command,
  state: PublishState,
  issueNumber: number,
  labels: readonly string[],
): void {
  const issue = readIssue(command, issueNumber)
  const missing = labels.filter((label) => !issue.labels.includes(label))
  if (missing.length === 0) return
  for (const label of missing) {
    gh(command, 'issue', 'edit', String(issueNumber), '--add-label', label)
  }
  const readBack = readIssue(command, issueNumber)
  const absent = labels.filter((label) => !readBack.labels.includes(label))
  if (absent.length > 0) {
    throw new RetroError(
      `read-back failed: issue #${String(issueNumber)} lacks ${absent.join(', ')}`,
    )
  }
  state.labeled.push({ issue: issueNumber, labels: missing })
}

function commentOnce(
  command: Command,
  state: PublishState,
  issueNumber: number,
  body: string,
): boolean {
  const current = readIssue(command, issueNumber)
  const expected = normalizedContent(body)
  const marker = windowMarker(state.window.id)
  const marked = current.comments.filter((comment) => comment.includes(marker))
  if (marked.length > 0) {
    // A marker alone only proves some comment landed. The recovery replay is
    // accepted only when one marked comment carries the full approved text.
    if (marked.some((comment) => normalizedContent(comment) === expected)) return false
    throw new RetroError(
      `reconciliation failed: issue #${String(issueNumber)} carries a marked comment with different text than the approved one`,
    )
  }
  gh(command, 'issue', 'comment', String(issueNumber), '--body', body)
  const readBack = readIssue(command, issueNumber)
  if (!readBack.comments.some((comment) => normalizedContent(comment) === expected)) {
    throw new RetroError(
      `read-back failed: the comment on issue #${String(issueNumber)} is missing`,
    )
  }
  state.commented.push(issueNumber)
  return true
}

function closeIssue(command: Command, state: PublishState, issueNumber: number): void {
  if (readIssue(command, issueNumber).state === 'closed') return
  gh(command, 'issue', 'close', String(issueNumber), '--reason', 'completed')
  const readBack = readIssue(command, issueNumber)
  if (readBack.state !== 'closed') {
    throw new RetroError(`read-back failed: issue #${String(issueNumber)} is still open`)
  }
  state.closed.push(issueNumber)
}

function reopenIssue(command: Command, state: PublishState, issueNumber: number): void {
  if (readIssue(command, issueNumber).state === 'open') return
  gh(command, 'issue', 'reopen', String(issueNumber))
  const readBack = readIssue(command, issueNumber)
  if (readBack.state !== 'open') {
    throw new RetroError(`read-back failed: issue #${String(issueNumber)} is still closed`)
  }
  state.reopened.push(issueNumber)
}

/** The generated comment that closes a quiet issue. */
export function oneOffComment(): string {
  return ONE_OFF_CLOSE
}

/** Find the one canonical issue a hidden key names; ambiguity is a hard failure. */
function issuesWithKey(inventory: readonly Issue[], key: string): Issue[] {
  return inventory.filter((issue) => issueKeys(issue).has(key))
}

/** The five public sections every created issue must carry. */
const REQUIRED_SECTIONS = ['What', 'Evidence', 'Proposed change', 'Acceptance', 'Environment']

/** Level-2 section bodies of one Markdown document, keyed by lower-case heading. */
function sectionBodies(content: string): Map<string, string> {
  const sections = new Map<string, string[]>()
  let name: string | undefined
  let lines: string[] = []
  const flush = (): void => {
    if (name !== undefined) sections.set(name, lines)
  }
  for (const line of content.split(/\r?\n/u)) {
    const heading = /^##\s+(.+?)\s*$/u.exec(line)
    if (heading !== null) {
      flush()
      name = (heading[1] ?? '').toLowerCase()
      lines = []
      continue
    }
    if (name !== undefined) lines.push(line)
  }
  flush()
  return new Map([...sections].map(([key, value]) => [key, value.join('\n').trim()]))
}

/** A section body without hidden HTML comments; a comment carries no public fact. */
function visibleSectionText(body: string): string {
  return body.replace(/<!--[\s\S]*?-->/gu, '').trim()
}

/** Refuse a create body that omits or empties one of the five public sections. */
function requirePublicationSections(content: string): void {
  const bodies = sectionBodies(content)
  const missing = REQUIRED_SECTIONS.filter(
    (section) => visibleSectionText(bodies.get(section.toLowerCase()) ?? '') === '',
  )
  if (missing.length > 0) {
    throw new RetroError(
      `the candidate body needs a non-empty ${missing.map((section) => `"${section}"`).join(', ')} section; every created issue carries What, Evidence, Proposed change, Acceptance, and Environment`,
    )
  }
}

/** Create one issue, read it back, and verify the approved payload. */
function createIssue(command: Command, state: PublishState, candidate: PlanCandidate): number {
  if (candidate.title === undefined || candidate.body === undefined) {
    throw new RetroError('the candidate has no create content')
  }
  const body = withMarkers(candidate.body, candidate.key, state.window.id)
  requirePublicationSections(candidate.body)
  requirePublicContent(
    candidate.title,
    { tracked: state.tracked, repository: state.repository },
    'the candidate title',
  )
  requirePublicContent(
    body,
    { tracked: state.tracked, repository: state.repository },
    'the candidate body',
  )
  const result = call(command, 'gh', [
    'issue',
    'create',
    '--title',
    candidate.title,
    '--body',
    body,
    '--label',
    'retro',
  ])
  if (result.status !== 0) {
    throw new RetroError(
      `the create response for the candidate ranked ${String(candidate.rank)} was not a success (${detailOf(result)}); the window stays pending, rerun to reconcile`,
    )
  }
  const number = Number(/\/issues\/(\d+)(?:\/|$)/u.exec(result.stdout.trim())?.[1] ?? Number.NaN)
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new RetroError(
      `the create response for the candidate ranked ${String(candidate.rank)} named no issue; the window stays pending, rerun to reconcile`,
    )
  }
  const readBack = readIssue(command, number)
  if (normalizedContent(readBack.title) !== normalizedContent(candidate.title)) {
    throw new RetroError(
      `read-back failed: issue #${String(number)} does not carry the approved title`,
    )
  }
  if (normalizedContent(readBack.body) !== normalizedContent(body)) {
    throw new RetroError(
      `read-back failed: issue #${String(number)} does not carry the approved body`,
    )
  }
  if (!readBack.labels.includes('retro')) {
    throw new RetroError(`read-back failed: issue #${String(number)} is missing the retro label`)
  }
  state.created.push(number)
  state.touched.add(number)
  state.progress.quiet[String(number)] = { windows: [] }
  return number
}

/** Reconcile an issue already created by this pending window. */
function reconcileCreated(
  command: Command,
  state: PublishState,
  issue: Issue,
  candidate: PlanCandidate,
): void {
  if (candidate.title !== undefined && candidate.body !== undefined) {
    const expected = withMarkers(candidate.body, candidate.key, state.window.id)
    requirePublicationSections(candidate.body)
    requirePublicContent(
      candidate.title,
      { tracked: state.tracked, repository: state.repository },
      'the candidate title',
    )
    requirePublicContent(
      expected,
      { tracked: state.tracked, repository: state.repository },
      'the candidate body',
    )
    if (normalizedContent(issue.title) !== normalizedContent(candidate.title)) {
      throw new RetroError(
        `reconciliation failed: issue #${String(issue.number)} does not carry the approved title from the interrupted create`,
      )
    }
    if (normalizedContent(issue.body) !== normalizedContent(expected)) {
      throw new RetroError(
        `reconciliation failed: issue #${String(issue.number)} does not carry the approved body from the interrupted create`,
      )
    }
  }
  ensureLabels(command, state, issue.number, ['retro'])
  state.reconciled.push(issue.number)
  state.touched.add(issue.number)
}

/** Comment on an existing canonical issue, apply its labels, and reopen it when it recurs. */
function recurOnIssue(
  command: Command,
  state: PublishState,
  issue: Issue,
  candidate: PlanCandidate,
  ownedBy: ActiveChange | undefined,
): void {
  if (candidate.comment === undefined) {
    throw new RetroError(`the candidate matching issue #${String(issue.number)} needs a comment`)
  }
  const prefix = ownedBy === undefined ? '' : `tracked in ${ownedBy.name}\n\n`
  const body = withMarkers(`${prefix}${candidate.comment}`, candidate.key, state.window.id)
  requirePublicContent(
    body,
    { tracked: state.tracked, repository: state.repository },
    'the candidate comment',
  )

  const windows = issueWindows(issue)
  windows.add(state.window.id)
  const labels = priorityLabels(windows.size)
  ensureLabels(command, state, issue.number, labels)
  commentOnce(command, state, issue.number, body)
  reopenIssue(command, state, issue.number)
  state.progress.quiet[String(issue.number)] = { windows: [] }
  state.touched.add(issue.number)
}

/** Apply quiet accounting and close issues that completed four quiet windows. */
function applyQuietWindows(command: Command, state: PublishState, root: string): void {
  if (!state.plan.fullyObserved) {
    // A coverage gap breaks the consecutive streak; nothing can be closed.
    for (const key of Object.keys(state.progress.quiet)) state.progress.quiet[key] = { windows: [] }
    return
  }
  const policy = pendingReleasePolicy(root)
  const merges = recordedMergeCompletions(policy.stateRoots)
  for (const issue of state.inventory) {
    if (issue.state !== 'open' || !issue.labels.includes('retro')) continue
    // Implemented backlog issues wait for release closeout, identified from the
    // configured completion label or a recorded confirmed merge.
    if (awaitingRelease({ command, repository: state.repository, policy, merges, issue })) continue
    if (state.touched.has(issue.number)) continue
    const current = state.progress.quiet[String(issue.number)] ?? { windows: [] }
    if (!current.windows.includes(state.window.id)) current.windows.push(state.window.id)
    if (current.windows.length < QUIET_WINDOWS) {
      state.progress.quiet[String(issue.number)] = current
      continue
    }
    const body = withWindowMarker(oneOffComment(), state.window.id)
    requirePublicContent(
      body,
      { tracked: state.tracked, repository: state.repository },
      `close comment for issue #${String(issue.number)}`,
    )
    // A replay may find the comment already stored; the close still reconciles.
    commentOnce(command, state, issue.number, body)
    closeIssue(command, state, issue.number)
    state.progress.quiet[String(issue.number)] = { windows: [] }
    state.reconciled.push(issue.number)
  }
}

/**
 * Apply one plan: validate prerequisites, exact content, dedupe, ownership,
 * cap, priority, quiet windows, and read-back, then commit private progress.
 */
export function publishPlan(options: PublishOptions): PublishResult {
  const lock = options.lockHeld === true ? undefined : acquireLock(options.root, options.now)
  try {
    const { window, progress } = freezeWindow(options.root, options.now)
    const savedPlan = defaultPlanFile(options.root)
    const replacesSaved = resolve(options.planFile) !== resolve(savedPlan)
    let planText: string
    let incomingPlan: Plan
    try {
      planText = readFileSync(options.planFile, 'utf8')
      incomingPlan = parsePlan(planText)
    } catch (error) {
      if (error instanceof RetroError) throw error
      throw new RetroError(`the plan could not be read: ${options.planFile}`)
    }
    if (incomingPlan.window.to !== window.to || incomingPlan.window.from !== window.from) {
      throw new RetroError(
        `the plan window (${incomingPlan.window.from ?? 'start'}..${incomingPlan.window.to}) does not match the pending window (${window.id}); rerun preflight and rebuild the plan`,
      )
    }
    let pendingEntries = readPendingSubmissions(options.root)
    let savedRaw = existsSync(savedPlan) ? readFileSync(savedPlan, 'utf8') : undefined
    let savedProvisional =
      savedRaw !== undefined && pendingEntries.some((entry) => entry.plan === savedRaw)
    let recovery: Plan | undefined
    if (savedRaw !== undefined && !savedProvisional) recovery = readRecoveryPlan(savedPlan)
    const hasRecovery =
      recovery !== undefined &&
      recovery.window.from === window.from &&
      recovery.window.to === window.to
    const dropOrphanedProvisional = (): void => {
      if (
        savedProvisional &&
        savedRaw !== undefined &&
        !pendingEntries.some((entry) => entry.plan === savedRaw)
      ) {
        rmSync(savedPlan, { force: true })
        savedRaw = undefined
        savedProvisional = false
      }
    }
    let fold = foldPendingSubmissions(pendingEntries, incomingPlan, planText, window)
    let combinedResult = combinePendingWithRecovery(hasRecovery ? recovery : undefined, fold)
    while ('conflict' in combinedResult) {
      const { conflict } = combinedResult
      const isCurrent = conflict.source === fold.currentIndex
      if (conflict.source !== undefined && conflict.source < pendingEntries.length) {
        pendingEntries = pendingEntries.filter((_, index) => index !== conflict.source)
        savePendingSubmissions(options.root, pendingEntries)
        dropOrphanedProvisional()
      }
      if (isCurrent || conflict.source === undefined) throw conflict.error
      fold = foldPendingSubmissions(pendingEntries, incomingPlan, planText, window)
      combinedResult = combinePendingWithRecovery(hasRecovery ? recovery : undefined, fold)
    }
    let plan = combinedResult.plan
    let provisionalWritten = false
    if (replacesSaved && savedRaw === undefined) {
      const provisionalText =
        planIdentity(plan) === planIdentity(incomingPlan)
          ? planText
          : `${JSON.stringify(plan, null, 2)}\n`
      persistPlan(savedPlan, provisionalText)
      provisionalWritten = true
    }
    // Keep the first submission recoverable before reading any positions.
    const storedPositions = readStoredPositions(options.root, window, options.readPositionsFile)
    let pendingChanged = false
    if (storedPositions.file !== undefined) {
      pendingEntries = pendingEntries.map((entry) => {
        if (entry.positions !== undefined) return entry
        try {
          const parsed = parsePlan(entry.plan)
          if (
            parsed.window.from === window.from &&
            parsed.window.to === window.to &&
            parsed.candidates.length > 0
          ) {
            pendingChanged = true
            return {
              ...entry,
              positions: {
                from: window.from,
                to: window.to,
                processed: { ...storedPositions.processed },
                ...(storedPositions.incomplete === true ? { incomplete: true } : {}),
              },
            }
          }
        } catch {
          // Ignore an unreadable pending entry; accepted state stays authoritative.
        }
        return entry
      })
      if (pendingChanged) savePendingSubmissions(options.root, pendingEntries)
    }
    const acceptedBinding =
      storedPositions.accepted ??
      (storedPositions.plan === undefined
        ? undefined
        : { plan: storedPositions.plan, processed: storedPositions.processed })
    const recoveryId = hasRecovery && recovery !== undefined ? planIdentity(recovery) : undefined

    const check = checkPrerequisites(options.command)
    if (check.ok === false) throw new RetroError(check.remedy, 2)
    const repository = check.repository
    const cap = progress.cap ?? retroJobCap(options.root)
    const changes = readActiveChanges(options.command, options.root)
    const tracked = readTrackedFiles(options.command)

    // Validate everything this plan will publish before any public write. A
    // create needs the five sections; a recurrence or tracked change only needs
    // its comment accepted. The positions are committed only once every
    // operation succeeded, so no position advances without its plan on disk.
    const validateCandidates = (candidatePlan: Plan): void => {
      const context = { tracked, repository }
      for (const candidate of candidatePlan.candidates) {
        const creates =
          candidate.title !== undefined &&
          candidate.body !== undefined &&
          candidate.match === undefined &&
          candidate.owningChange === undefined
        if (creates && candidate.title !== undefined && candidate.body !== undefined) {
          requirePublicationSections(candidate.body)
          requirePublicContent(candidate.title, context, 'the candidate title')
          requirePublicContent(
            withMarkers(candidate.body, candidate.key, window.id),
            context,
            'the candidate body',
          )
        }
        if (candidate.comment !== undefined) {
          // The outgoing comment carries the owner prefix the publishing path
          // adds, so the check runs on the exact body that would be sent.
          const owner =
            candidate.owningChange === undefined
              ? undefined
              : changes.find((change) => change.name === candidate.owningChange)
          const prefix = owner === undefined ? '' : `tracked in ${owner.name}\n\n`
          requirePublicContent(
            withMarkers(`${prefix}${candidate.comment}`, candidate.key, window.id),
            context,
            'the candidate comment',
          )
        }
      }
    }
    const pendingSnapshots = (): PositionSnapshot[] =>
      pendingEntries.flatMap((entry) => {
        if (entry.positions === undefined) return []
        try {
          const parsed = parsePlan(entry.plan)
          return parsed.window.from === window.from &&
            parsed.window.to === window.to &&
            entry.positions.from === window.from &&
            entry.positions.to === window.to
            ? [entry.positions]
            : []
        } catch {
          return []
        }
      })
    let unresolvedValidation: unknown
    let rejectedCurrent = false
    for (;;) {
      try {
        validateCandidates(plan)
        break
      } catch (error) {
        unresolvedValidation = error
        const failing: number[] = []
        pendingEntries.forEach((entry, index) => {
          try {
            const parsed = parsePlan(entry.plan)
            if (parsed.window.from === window.from && parsed.window.to === window.to) {
              validateCandidates(parsed)
            }
          } catch {
            failing.push(index)
          }
        })
        let incomingFails = false
        if (fold.currentIndex === pendingEntries.length) {
          try {
            validateCandidates(incomingPlan)
          } catch {
            incomingFails = true
          }
        }
        if (failing.length === 0 && !incomingFails) break
        const currentActual =
          fold.currentIndex < pendingEntries.length ? fold.currentIndex : undefined
        const currentRejected =
          incomingFails || (currentActual !== undefined && failing.includes(currentActual))
        if (failing.length > 0) {
          pendingEntries = pendingEntries.filter((_, index) => !failing.includes(index))
          savePendingSubmissions(options.root, pendingEntries)
          dropOrphanedProvisional()
        }
        if (currentRejected) {
          rejectedCurrent = true
          break
        }
        fold = foldPendingSubmissions(pendingEntries, incomingPlan, planText, window)
        const rebuilt = combinePendingWithRecovery(hasRecovery ? recovery : undefined, fold)
        if ('conflict' in rebuilt) {
          unresolvedValidation = rebuilt.conflict.error
          break
        }
        plan = rebuilt.plan
        unresolvedValidation = undefined
      }
    }
    if (rejectedCurrent || unresolvedValidation !== undefined) {
      if (provisionalWritten) rmSync(savedPlan, { force: true })
      throw unresolvedValidation
    }
    const activePending = pendingSnapshots()
    let coverageAdjusted = false
    if (storedPositions.incomplete === true && plan.fullyObserved) {
      const union: Record<string, number> = {}
      const mergeInto = (source: Readonly<Record<string, number>>): void => {
        for (const [session, seq] of Object.entries(source)) {
          union[session] = Math.max(union[session] ?? -1, seq)
        }
      }
      if (recoveryId !== undefined && acceptedBinding?.plan === recoveryId) {
        mergeInto(acceptedBinding.processed)
      }
      for (const snapshot of activePending) mergeInto(snapshot.processed)
      const completeCover = activePending.some(
        (snapshot) =>
          snapshot.incomplete !== true &&
          Object.entries(union).every(
            ([session, seq]) => (snapshot.processed[session] ?? -1) >= seq,
          ),
      )
      if (!completeCover) {
        plan = { ...plan, fullyObserved: false }
        coverageAdjusted = true
      }
    }
    const planId = planIdentity(plan)
    // Positions are bound to the plan that observed them: a changed plan
    // resumes the saved actions, but it may not commit positions it never
    // published. A re-collection binds them afresh after validation.
    if (
      storedPositions.file !== undefined &&
      storedPositions.plan !== undefined &&
      storedPositions.plan !== planId
    ) {
      if (provisionalWritten) rmSync(savedPlan, { force: true })
      throw new RetroError(
        `the stored evidence positions for window ${window.id} were bound to a different plan; rerun the evidence tool for this window and rebuild the plan, the pending window and the saved recovery plan are unchanged`,
      )
    }
    const chosenPositions: Record<string, number> = {}
    const mergeChosen = (source: Readonly<Record<string, number>>): void => {
      for (const [session, seq] of Object.entries(source)) {
        chosenPositions[session] = Math.max(chosenPositions[session] ?? -1, seq)
      }
    }
    if (recoveryId !== undefined && acceptedBinding?.plan === recoveryId) {
      mergeChosen(acceptedBinding.processed)
    }
    for (const snapshot of activePending) mergeChosen(snapshot.processed)
    if (storedPositions.plan === planId) mergeChosen(storedPositions.processed)
    if (pendingEntries.length === 0 && storedPositions.plan === undefined) {
      mergeChosen(storedPositions.processed)
    }
    if (storedPositions.file !== undefined && storedPositions.plan === undefined) {
      stampPositions(storedPositions.file, window, chosenPositions, planId)
    }
    let savedMatchesPlan = false
    if (existsSync(savedPlan)) {
      try {
        savedMatchesPlan = planIdentity(parsePlan(readFileSync(savedPlan, 'utf8'))) === planId
      } catch {
        savedMatchesPlan = false
      }
    }
    if (replacesSaved && !savedMatchesPlan) {
      const acceptedText =
        provisionalWritten && !coverageAdjusted && planIdentity(plan) === planIdentity(incomingPlan)
          ? planText
          : `${JSON.stringify(plan, null, 2)}\n`
      persistPlan(savedPlan, acceptedText)
    }
    clearPendingSubmissions(options.root)

    const inventory = readInventory(options.command, repository).issues

    const state: PublishState = {
      progress,
      window,
      tracked,
      repository,
      inventory,
      changes,
      plan,
      created: [],
      commented: [],
      labeled: [],
      reopened: [],
      closed: [],
      reconciled: [],
      withheld: [],
      touched: new Set<number>(),
    }

    // Issues this pending window already created count against the cap even
    // when the create response was lost. Only the issue body can prove a create;
    // a recurrence comment carries the same window marker but is not a create.
    const createdInWindow = inventory.filter(
      (issue) =>
        markerValues(issue.body, WINDOW_MARKER).includes(window.id) && issueKeys(issue).size > 0,
    )
    for (const issue of createdInWindow) state.touched.add(issue.number)

    const candidates = [...plan.candidates].sort(
      (left, right) => left.rank - right.rank || left.key.localeCompare(right.key),
    )
    const creates: PlanCandidate[] = []
    for (const candidate of candidates) {
      const keyed = issuesWithKey(inventory, candidate.key)
      if (keyed.length > 1) {
        state.withheld.push({ key: candidate.key, reason: 'several issues carry this stable key' })
        continue
      }
      let canonical: Issue | undefined = keyed[0]
      let ownedBy: ActiveChange | undefined
      if (candidate.owningChange !== undefined) {
        ownedBy = changes.find((change) => change.name === candidate.owningChange)
        if (ownedBy === undefined) {
          state.withheld.push({
            key: candidate.key,
            reason: `owning change "${candidate.owningChange}" is not active`,
          })
          continue
        }
        if (ownedBy.fixes.length === 0) {
          state.withheld.push({
            key: candidate.key,
            reason: `owning change "${ownedBy.name}" names no matching issue through Fixes`,
          })
          continue
        }
        if (candidate.match !== undefined) {
          if (!ownedBy.fixes.includes(candidate.match)) {
            state.withheld.push({
              key: candidate.key,
              reason: `owning change "${ownedBy.name}" does not name issue #${String(candidate.match)}`,
            })
            continue
          }
          canonical = inventory.find((issue) => issue.number === candidate.match)
          if (canonical === undefined) {
            state.withheld.push({
              key: candidate.key,
              reason: `declared match #${String(candidate.match)} is not in the inventory`,
            })
            continue
          }
        } else if (ownedBy.fixes.length > 1) {
          state.withheld.push({
            key: candidate.key,
            reason: `owning change "${ownedBy.name}" names several issues; ownership is ambiguous`,
          })
          continue
        } else {
          // Ownership is confirmed. With no public issue to receive the
          // comment, the owning change stays the only destination: create nothing.
          const fix = ownedBy.fixes[0]
          canonical =
            fix === undefined ? undefined : inventory.find((issue) => issue.number === fix)
          if (fix === undefined || canonical === undefined) {
            state.withheld.push({
              key: candidate.key,
              reason: `owning change "${ownedBy.name}" names issue #${String(fix)}, which is not in the inventory`,
            })
            continue
          }
        }
      }
      if (canonical === undefined && candidate.match !== undefined) {
        canonical = inventory.find((issue) => issue.number === candidate.match)
        if (canonical === undefined) {
          state.withheld.push({
            key: candidate.key,
            reason: `declared match #${String(candidate.match)} is not in the inventory`,
          })
          continue
        }
      }
      if (canonical !== undefined) {
        const keys = issueKeys(canonical)
        if (keys.size > 0 && !keys.has(candidate.key)) {
          state.withheld.push({
            key: candidate.key,
            reason: `issue #${String(canonical.number)} carries a different stable key`,
          })
          continue
        }
        const createdHere = markerValues(canonical.body, WINDOW_MARKER).includes(window.id)
        if (createdHere && candidate.owningChange === undefined) {
          // Replay of a create whose response was lost: reconcile, never duplicate.
          reconcileCreated(options.command, state, canonical, candidate)
          continue
        }
        try {
          recurOnIssue(options.command, state, canonical, candidate, ownedBy)
        } catch (error) {
          if (error instanceof RetroError) throw error
          throw new RetroError(messageOf(error))
        }
        continue
      }
      creates.push(candidate)
    }
    const remaining = Math.max(0, cap - createdInWindow.length)
    for (const candidate of creates) {
      if (state.created.length >= remaining) {
        state.withheld.push({
          key: candidate.key,
          reason: `beyond the ${String(cap)}-create ceiling for this window`,
        })
        continue
      }
      createIssue(options.command, state, candidate)
    }

    applyQuietWindows(options.command, state, options.root)

    // Commit only after every public read-back succeeded. The saved positions
    // come only from the Host-written positions file of this very window: the
    // model's plan cannot lower or raise a position.
    const next: Progress = {
      ...progress,
      lastCutoff: window.to,
      processed: { ...progress.processed, ...chosenPositions },
      quiet: { ...progress.quiet },
      recentWindows: [
        ...progress.recentWindows,
        {
          id: window.id,
          from: window.from,
          to: window.to,
          fullyObserved: plan.fullyObserved,
          plan: planId,
          at: new Date(options.now).toISOString(),
        },
      ].slice(-RECENT_WINDOWS),
    }
    delete next.pending
    saveProgress(progressFile(options.root), next)
    // The window's positions are now committed for this exact plan; the saved
    // plan, its rollback copy, and this window's own positions file are
    // consumed, while another window's file stays for it.
    rmSync(savedPlan, { force: true })
    clearPendingSubmissions(options.root)
    if (storedPositions.file !== undefined) rmSync(storedPositions.file, { force: true })

    const quiet: Record<string, readonly string[]> = {}
    for (const [issue, value] of Object.entries(next.quiet)) quiet[issue] = value.windows
    return {
      window,
      fullyObserved: plan.fullyObserved,
      created: state.created,
      commented: state.commented,
      labeled: state.labeled,
      reopened: state.reopened,
      closed: state.closed,
      reconciled: state.reconciled,
      withheld: [...state.withheld, ...(plan.withheld ?? []).map((reason) => ({ reason }))],
      quiet,
    }
  } finally {
    if (lock !== undefined) releaseLock(lock)
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export interface MainOptions {
  root?: string
  command?: Command
  now?: number
  /**
   * The child environment for every `gh`/`openspec` call. The Host tool passes
   * the minted installation token here; the direct CLI inherits its caller.
   */
  env?: NodeJS.ProcessEnv
  out?: (line: string) => void
  err?: (line: string) => void
  /** The caller already owns the durable publisher lock. */
  lockHeld?: boolean
}

interface ParsedArguments {
  mode: 'preflight' | 'inventory' | 'publish'
  plan?: string
  json: boolean
}

function parseArguments(argv: readonly string[]): ParsedArguments {
  const mode = argv[0]
  if (mode !== 'preflight' && mode !== 'inventory' && mode !== 'publish') {
    throw new RetroError(USAGE, 2)
  }
  let plan: string | undefined
  let json = false
  for (let index = 1; index < argv.length; index += 1) {
    const flag = argv[index]
    if (flag === '--json') {
      json = true
      continue
    }
    if (flag === '--plan') {
      const value = argv[index + 1]
      if (value === undefined || value.trim() === '' || value.startsWith('--')) {
        throw new RetroError(`--plan needs a file path\n${USAGE}`, 2)
      }
      plan = value
      index += 1
      continue
    }
    throw new RetroError(`unknown argument: ${flag}\n${USAGE}`, 2)
  }
  if (mode === 'publish' && plan === undefined) {
    throw new RetroError(`publish needs --plan <file>\n${USAGE}`, 2)
  }
  return { mode, ...(plan === undefined ? {} : { plan }), json }
}

export function main(argv: readonly string[], options: MainOptions = {}): number {
  const out = options.out ?? console.log
  const err = options.err ?? console.error
  const command = withEnv(options.command ?? spawn, options.env)
  const root = options.root ?? process.cwd()
  const now = options.now ?? Date.now()
  try {
    const parsed = parseArguments(argv)
    if (parsed.mode === 'preflight') {
      const result = preflight(command, root, now)
      if (result.ok === false) {
        err(`session-retro: ${result.remedy}`)
        return 2
      }
      // preflight has already frozen the pending window from a single, locked
      // progress snapshot; the response is that same snapshot, never a reread.
      if (parsed.json) {
        out(
          JSON.stringify({
            ok: true,
            window: result.prerequisites.window,
            firstRun: result.prerequisites.firstRun,
            pending: result.prerequisites.pending,
            processed: result.prerequisites.processed,
            repository: result.prerequisites.repository,
          }),
        )
      } else {
        out(
          `window: ${result.prerequisites.window.from ?? 'start'}..${result.prerequisites.window.to}`,
        )
        out(`first run: ${String(result.prerequisites.firstRun)}`)
      }
      return 0
    }
    if (parsed.mode === 'inventory') {
      const identity = repositoryOf(command)
      if (identity.ok === false) {
        err(`session-retro: ${identity.remedy}`)
        return 2
      }
      const inventory = readInventory(command, identity.repository)
      if (parsed.json) {
        out(JSON.stringify({ complete: true, issues: inventory.issues }, null, 2))
      } else {
        for (const issue of inventory.issues) {
          out(`#${String(issue.number)} [${issue.state}] ${issue.title}`)
        }
      }
      return 0
    }
    const planFile = parsed.plan === undefined ? defaultPlanFile(root) : resolve(root, parsed.plan)
    if (!existsSync(planFile)) {
      err(`session-retro: the plan file does not exist: ${planFile}`)
      return 1
    }
    const result = publishPlan({
      root,
      planFile,
      command,
      now,
      ...(options.lockHeld === true ? { lockHeld: true } : {}),
    })
    out(JSON.stringify(result, null, 2))
    return 0
  } catch (error) {
    const retro = error instanceof RetroError ? error : new RetroError(messageOf(error))
    err(`session-retro: ${retro.message}`)
    return retro.exitCode
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2))
}
