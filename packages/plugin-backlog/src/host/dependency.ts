import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { samePath } from './checkout.js'
import { type CommandRunner, commandInvocation } from './command.js'
import {
  acquireLease,
  appendJournalEntry,
  ensureStateDirectory,
  type Owner,
  readLease,
  readTaskBinding,
  reconcileExpiration,
  releaseLease,
  withCheckoutLock,
  writeJsonFile,
} from './state.js'

/**
 * The dependency update job: one Host-owned procedure per inventory row, the
 * upstream-replacement assessment gate, and the per-run report under
 * `.dsh/backlog/dependency/`.
 *
 * `check` runs the shared read-only inventory check over the fetched checkout
 * and records every row's state plus the admissible selection. `prepare` accepts
 * the skill's assessments, persists them before any procedure, routes `retire`
 * findings to the normal OpenSpec process, and applies only the remaining
 * routine procedures. `open` refuses an unsupported row, a stale or incomplete
 * assessment, an already-open dependency pull request, or a failed gate; the
 * aggregated pull request itself belongs to the publication path.
 *
 * The inventory is read from the checkout's committed
 * `inventory.generated.ts`, the generated form the dashboard serves and
 * `pnpm gen:check` keeps in sync with `dependencies.yml`; this package ships no
 * YAML parser and adds no dependency for one. The shared check is injected as a
 * seam for the same reason: no sibling plugin is imported here.
 *
 * One batch belongs to one run: `check`, `prepare`, and `open` share the
 * dependency lease, and a report is only replaced after the work it already
 * applied and deferred has been reconciled against the working tree.
 */

/** The registry job this tool runs. */
const JOB = 'dependency-update'

/** Repository path of the inventory's owning document. */
const INVENTORY_DOCUMENT = 'packages/plugin-dependencies/dependencies.yml'

/** Repository path of the generated inventory module the checkout carries. */
const INVENTORY_MODULE = 'packages/plugin-dependencies/src/host/inventory.generated.ts'

/** The run report inside the automation checkout. */
const REPORT = join('.dsh', 'backlog', 'dependency', 'report.json')

/** Head prefix of the aggregated dependency pull request. */
const BRANCH_PREFIX = 'automation/dependencies/'

/** Every state the shared check may report for one row. */
const ROW_STATES: ReadonlySet<string> = new Set([
  'current',
  'update',
  'decision',
  'unpinned',
  'installed',
  'not-installed',
  'needs-attention',
  'could-not-check',
])

/** One row state as the shared check reports it. */
export type DependencyRowState =
  | 'current'
  | 'update'
  | 'decision'
  | 'unpinned'
  | 'installed'
  | 'not-installed'
  | 'needs-attention'
  | 'could-not-check'

/** What this module reads of the shared check's per-row outcome. */
export interface CheckedRow {
  readonly id: string
  readonly state: DependencyRowState
  readonly current: string | null
  readonly target: string | null
  readonly latest: string | null
  readonly detail: string
  readonly releaseAvailable: boolean
}

/** What this module reads of the shared check's outcome. */
export interface CheckedInventory {
  readonly checkedAt: string
  readonly complete: boolean
  readonly rows: readonly CheckedRow[]
}

/** The inventory fields a procedure reads; the shared check validates the rest. */
export interface InventoryRowDocument {
  readonly id: string
  readonly pinned: string | null
  readonly shape: string
  readonly owner: { readonly document: string }
}

/** The parsed inventory document, narrowed to what this module reads. */
export interface InventoryDocument {
  readonly rows: readonly InventoryRowDocument[]
}

/** The Host seams this tool needs; tests replace them. */
export interface DependencySeams {
  readonly resolveRoot: (exec: ToolRunContext) => string
  readonly git: CommandRunner
  readonly gh: CommandRunner
  readonly run: CommandRunner
  /**
   * The shared read-only check: `checkInventory({ root, inventory, ... })` with
   * its own budget, runtimes, and presence environment. `inventory` is the
   * parsed document from the checkout; the registration wires the real contract.
   */
  readonly check: (input: {
    readonly root: string
    readonly inventory: unknown
    readonly signal?: AbortSignal
  }) => Promise<CheckedInventory>
  readonly now: () => number
}

/** One skipped inventory row and why. */
interface SkippedRow {
  readonly id: string
  readonly state: DependencyRowState
  readonly reason: string
}

/** One assessed upstream capability or the explicit no-overlap record. */
interface FindingRecord {
  readonly capability: string
  readonly local: string
  readonly decision: 'retire' | 'retain'
  readonly rationale: string
  readonly replacement?: string
  readonly gap?: string
  readonly evidence?: string
  readonly change?: string
  readonly pullRequest?: number
}

/** The upstream-replacement research for one selected row. */
interface AssessmentRecord {
  readonly row: string
  readonly sha: string
  readonly current: string
  readonly target: string
  readonly sources: readonly string[]
  readonly comparison: 'no-overlap' | 'findings'
  readonly findings: readonly FindingRecord[]
}

/** One deferred retirement: its migration and verification work. */
interface RetirementRecord {
  readonly row: string
  readonly plugin: string
  readonly capability: string
  readonly replacement: string
  readonly rationale: string
  readonly change?: string
  readonly pullRequest?: number
  readonly migration: string
  readonly verification: string
  readonly nextAction: string
  readonly status: 'pending'
  readonly deferredRows: readonly string[]
}

/** One applied routine procedure. */
interface ProcedureRecord {
  readonly row: string
  readonly target: string
  readonly documents: readonly string[]
  readonly commands: readonly string[]
  /** The exact literals the procedure wrote; a later action verifies them. */
  readonly pins?: readonly AppliedPin[]
}

/** One prepared document replacement, recorded so a re-check can verify the tree. */
interface AppliedPin {
  readonly path: string
  /** The replacement literal the prepared document carries. */
  readonly text: string
  /** The inventory row block the literal belongs to, when the pin is row-scoped. */
  readonly row?: string
}

/** One recorded command of the publication gate. */
interface GateRecord {
  readonly command: string
  readonly exitCode: number
  readonly firstError?: string
}

/** The per-run report persisted in the automation checkout. */
interface DependencyReport {
  readonly runId: string
  /** The owner pair the batch belongs to; absent on reports written before attempts. */
  readonly owner?: Owner
  /** The acquisition attempt that last wrote this report; absent before attempts. */
  readonly attempt?: string
  readonly fetchedAt: string
  readonly date: string
  readonly sha: string
  readonly checkedAt: string
  readonly rows: readonly CheckedRow[]
  readonly selected: readonly string[]
  readonly skipped: readonly SkippedRow[]
  readonly assessments: readonly AssessmentRecord[]
  readonly deferred: readonly RetirementRecord[]
  readonly procedures: readonly ProcedureRecord[]
  readonly gates: readonly GateRecord[]
  readonly pullRequest: number | null
  readonly completedAt?: string
}

/** The command steps a repository procedure needs, in dependency order. */
type Step = 'install' | 'build' | 'gen' | 'validate'

/** The ordered steps; a run executes each needed step once. */
const STEPS: readonly Step[] = ['install', 'build', 'gen', 'validate']

/** The pnpm invocation of each step. */
const STEP_ARGUMENTS: Readonly<Record<Step, readonly string[]>> = {
  install: ['install'],
  build: ['build'],
  gen: ['gen'],
  validate: ['validate:repo'],
}

/** One owning-document replacement of the row's current pin. */
interface DocumentPin {
  readonly path: string
  /** Literal text before the value; the old and new value share it. */
  readonly before: string
  /** Literal text after the value. */
  readonly after: string
}

/** One row-scoped inventory replacement. */
interface InventoryPin {
  /** The inventory row block that holds the value. */
  readonly row: string
  readonly before: string
  readonly after: string
  /** The row whose checked value is replaced; defaults to the procedure row. */
  readonly from?: string
}

/** One Host-owned update procedure. */
interface Procedure {
  readonly row: string
  readonly documents?: readonly DocumentPin[]
  readonly inventory?: readonly InventoryPin[]
  readonly steps: readonly Step[]
}

/**
 * Rows deferred with a retirement even when they are not selected themselves.
 * The DSH engine target can supply desktop Computer Use, whose migration removes
 * the Nuphus MCP plugin.
 */
const DEPENDENTS: ReadonlyMap<string, readonly string[]> = new Map([['dsh-engine', ['nuphus-mcp']]])

/** A JSON dependency pin in a package manifest. */
function jsonPin(path: string, name: string, prefix = ''): DocumentPin {
  return { path, before: `"${name}": "${prefix}`, after: '"' }
}

/** A packageManager pin in the root manifest. */
const PACKAGE_MANAGER_PIN: DocumentPin = {
  path: 'package.json',
  before: '"packageManager": "pnpm@',
  after: '"',
}

/** The bundled Codex pin a fork NOTICE declares. */
const NOTICE_CODEX_PIN: DocumentPin = {
  path: 'packages/plugin-codex-subagent/NOTICE',
  before: 'pinned npm release `@openai/codex` `',
  after: '`',
}

/** The Hindsight runtime pin the setup defaults declare. */
const DEFAULTS_SERENA_PIN: DocumentPin = {
  path: 'packages/setup/defaults.yml',
  before: '- serena-agent==',
  after: '\n',
}

/** An inventory pin line. */
function inventoryPin(row: string, before: string, after = '\n', from?: string): InventoryPin {
  return { row, before, after, ...(from === undefined ? {} : { from }) }
}

/**
 * The one exact procedure per inventory row. A row without an entry here has no
 * Host-owned procedure yet, so `prepare` and `open` refuse it instead of running
 * the inventory's documented text.
 */
const PROCEDURES: ReadonlyMap<string, Procedure> = new Map(
  [
    {
      row: 'hindsight-package',
      documents: [
        jsonPin('packages/plugin-hindsight/package.json', '@vectorize-io/hindsight-coding-agents'),
      ],
      inventory: [inventoryPin('hindsight-package', 'pinned: ')],
      steps: ['install', 'build', 'gen', 'validate'],
    },
    {
      row: 'fflate',
      documents: [jsonPin('packages/plugin-hindsight/package.json', 'fflate')],
      inventory: [inventoryPin('fflate', 'pinned: ')],
      steps: ['install', 'build', 'gen', 'validate'],
    },
    {
      row: 'mcp-client',
      documents: [jsonPin('packages/plugin-mcp-lazy/package.json', '@modelcontextprotocol/client')],
      inventory: [inventoryPin('mcp-client', 'pinned: ')],
      steps: ['install', 'build', 'gen', 'validate'],
    },
    {
      row: 'yaml',
      documents: [jsonPin('packages/plugin-workflows/package.json', 'yaml')],
      inventory: [inventoryPin('yaml', 'pinned: ')],
      steps: ['install', 'build', 'gen', 'validate'],
    },
    {
      row: 'schemastery',
      documents: [
        jsonPin('packages/plugin-codex-subagent/package.json', '@deepseek-ai/schemastery', '~'),
      ],
      inventory: [
        inventoryPin('schemastery', 'pinned: '),
        inventoryPin('schemastery', 'range: "~', '"'),
      ],
      steps: ['install', 'build', 'gen', 'validate'],
    },
    {
      row: 'openai-codex',
      documents: [
        jsonPin('packages/plugin-codex-subagent/package.json', '@openai/codex'),
        NOTICE_CODEX_PIN,
      ],
      inventory: [
        inventoryPin('openai-codex', 'pinned: '),
        inventoryPin('codex-fork', 'version: ', '\n', 'openai-codex'),
      ],
      steps: ['install', 'build', 'gen', 'validate'],
    },
    {
      row: 'serena-agent',
      documents: [DEFAULTS_SERENA_PIN],
      inventory: [inventoryPin('serena-agent', 'pinned: ')],
      steps: ['gen', 'validate'],
    },
    {
      row: 'pnpm',
      documents: [PACKAGE_MANAGER_PIN],
      inventory: [inventoryPin('pnpm', 'pinned: ')],
      steps: ['install', 'validate'],
    },
  ].map((procedure) => [procedure.row, procedure as Procedure]),
)

/** A tool result; a refusal carries one remedy. */
type Result = { readonly ok: boolean; readonly action: string } & Record<string, unknown>

const JSON_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args: unknown, value: unknown) => [
    { type: 'text' as const, text: JSON.stringify(value, null, 2) },
  ],
} satisfies ToolDefinition['output']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function firstLine(text: string): string {
  return text.split('\n')[0]?.trim() ?? ''
}

function failure(action: string, reason: string, remedy: string): Result {
  return { ok: false, action, reason, remedy }
}

function success(action: string, extra: Record<string, unknown>): Result {
  return { ok: true, action, ...extra }
}

/** One action's answer and whether the run's batch is finished with it. */
interface RunOutcome {
  readonly result: Result
  readonly finished: boolean
}

/** The report file of one checkout. */
export function dependencyReportFile(root: string): string {
  return join(root, REPORT)
}

/** The owner pair one report belongs to; a pre-attempt report falls back to its run id. */
function reportOwner(report: DependencyReport): Owner {
  return report.owner ?? { job: JOB, runId: report.runId }
}

/**
 * Journal one foreign report's explicit handoff and answer the same batch
 * under this owner; the previous owner's last attempt is recorded expired first.
 */
async function handedOff(
  root: string,
  report: DependencyReport,
  ownership: BatchOwnership,
): Promise<DependencyReport> {
  if (reportOwner(report).runId !== ownership.runId) {
    await journalBatch(root, report, 'expired')
  }
  return {
    ...report,
    runId: ownership.runId,
    owner: { job: ownership.job, runId: ownership.runId },
    attempt: ownership.attempt,
  }
}

async function readReport(root: string): Promise<DependencyReport | undefined> {
  let text: string
  try {
    text = await readFile(dependencyReportFile(root), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(
      `The dependency report "${dependencyReportFile(root)}" is not valid JSON; remove it and run action "check" again`,
    )
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.rows) || !Array.isArray(parsed.selected)) {
    throw new Error(
      `The dependency report "${dependencyReportFile(root)}" is incomplete; remove it and run action "check" again`,
    )
  }
  return parsed as unknown as DependencyReport
}

async function writeReport(root: string, report: DependencyReport): Promise<void> {
  await ensureStateDirectory(root)
  await writeJsonFile(dependencyReportFile(root), report)
}

/** The checkout HEAD the batch is bound to. */
async function readHead(git: CommandRunner, root: string, signal?: AbortSignal): Promise<string> {
  const result = await git.run('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    ...(signal === undefined ? {} : { signal }),
  })
  const sha = result.stdout.trim()
  if (result.exitCode !== 0 || !/^[0-9a-f]{40}$/u.test(sha)) {
    throw new Error(
      `The dependency checkout "${root}" has no readable HEAD (git exit ${String(result.exitCode)}): ${firstLine(result.stderr)}`,
    )
  }
  return sha
}

/** One action's live lease identity: the owner pair and its acquisition attempt. */
interface BatchOwnership {
  readonly job: string
  readonly runId: string
  readonly attempt: string
}

/**
 * Whether this exact attempt still holds the live dependency lease. Every
 * report and working-tree write is preceded by this check, so an attempt whose
 * lease expired or was replaced never writes into the new owner's batch.
 */
async function stillOwns(
  root: string,
  seams: DependencySeams,
  ownership: BatchOwnership,
): Promise<boolean> {
  const lease = await readLease(root, JOB, seams.now)
  if (lease === undefined || !lease.active) return false
  return (
    lease.lease.job === ownership.job &&
    lease.lease.runId === ownership.runId &&
    lease.lease.attempt === ownership.attempt
  )
}

/** The refusal for an action whose lease no longer authorizes its writes. */
function leaseLost(action: string): RunOutcome {
  return {
    result: failure(
      action,
      'lease',
      'The dependency lease of this attempt expired or was taken over; run action "check" in the current batch before writing again',
    ),
    finished: true,
  }
}

/**
 * Write one owned report, refusing before the write when this attempt lost the lease.
 *
 * shortcut: the lease is re-read immediately before the atomic write instead of
 * holding it across the write; upgrade when a report write must be a compare-and-set.
 */
async function ownedReportWrite(
  root: string,
  seams: DependencySeams,
  ownership: BatchOwnership,
  action: string,
  report: DependencyReport,
): Promise<RunOutcome | undefined> {
  if (!(await stillOwns(root, seams, ownership))) return leaseLost(action)
  await writeReport(root, report)
  return undefined
}

/**
 * Read the inventory the checkout carries. The generated module is the same
 * validated document the dashboard serves and `pnpm gen:check` keeps in sync
 * with `dependencies.yml`; parsing its embedded JSON needs no YAML parser.
 *
 * shortcut: the checked inventory is the committed generated module, not the
 * YAML document; upgrade when a fetched tree can carry an absent or stale
 * module (`gen:check` keeps both files in sync today).
 */
async function readInventory(root: string): Promise<{
  readonly document: unknown
  readonly rows: readonly InventoryRowDocument[]
}> {
  const path = join(root, INVENTORY_MODULE)
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    throw new Error(
      `The checkout "${root}" has no readable ${INVENTORY_MODULE}; restore the inventory and run \`pnpm gen\` there, then retry`,
    )
  }
  const marker = 'export const INVENTORY'
  const at = text.indexOf(marker)
  const open = at === -1 ? -1 : text.indexOf('{', at)
  if (at === -1 || open === -1) {
    throw new Error(
      `The checkout "${root}" carries an unreadable ${INVENTORY_MODULE}; regenerate it with \`pnpm gen\` and retry`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(open))
  } catch {
    throw new Error(
      `The checkout "${root}" carries a ${INVENTORY_MODULE} that is not the generated inventory JSON; regenerate it with \`pnpm gen\` and retry`,
    )
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.rows)) {
    throw new Error(`The checkout "${root}" carries no inventory rows in ${INVENTORY_DOCUMENT}`)
  }
  const rows = parsed.rows.map((entry, index) => {
    const at = `inventory row[${String(index)}]`
    if (!isRecord(entry)) throw new Error(`${at} must be an object`)
    const id = entry.id
    if (typeof id !== 'string' || id.trim() === '') throw new Error(`${at}.id is missing`)
    const pinned = entry.pinned
    if (pinned !== null && typeof pinned !== 'string') {
      throw new Error(`${at}.pinned must be a string or null`)
    }
    const shape = entry.shape
    if (typeof shape !== 'string') throw new Error(`${at}.shape is missing`)
    const owner = isRecord(entry.owner) ? entry.owner.document : undefined
    if (typeof owner !== 'string' || owner.trim() === '') {
      throw new Error(`${at}.owner.document is missing`)
    }
    return { id, pinned, shape, owner: { document: owner } }
  })
  return { document: parsed, rows }
}

/** The shared check's rows, validated against the inventory they describe. */
function checkedRows(
  checked: CheckedInventory,
  inventory: readonly InventoryRowDocument[],
): readonly CheckedRow[] {
  if (!isRecord(checked) || !Array.isArray(checked.rows)) {
    throw new Error('The shared inventory check returned no rows; retry the check')
  }
  const known = new Set(inventory.map((row) => row.id))
  const seen = new Set<string>()
  const rows = checked.rows.map((entry): CheckedRow => {
    if (!isRecord(entry) || typeof entry.id !== 'string') {
      throw new Error('The shared inventory check reported a row without an id; retry the check')
    }
    const id = entry.id
    if (!known.has(id)) {
      throw new Error(
        `The shared inventory check reported row "${id}" that the fetched inventory does not carry`,
      )
    }
    if (seen.has(id)) throw new Error(`The shared inventory check reported row "${id}" twice`)
    seen.add(id)
    const state = entry.state
    if (typeof state !== 'string' || !ROW_STATES.has(state)) {
      throw new Error(
        `The shared inventory check reported unknown state "${String(state)}" for row "${id}"`,
      )
    }
    for (const field of ['current', 'target', 'latest'] as const) {
      const value = entry[field]
      if (value !== null && typeof value !== 'string') {
        throw new Error(
          `The shared inventory check reported an unreadable ${field} for row "${id}"`,
        )
      }
    }
    if (typeof entry.detail !== 'string') {
      throw new Error(`The shared inventory check reported no detail for row "${id}"`)
    }
    if (typeof entry.releaseAvailable !== 'boolean') {
      throw new Error(`The shared inventory check reported no release state for row "${id}"`)
    }
    return {
      id,
      state: state as DependencyRowState,
      current: entry.current as string | null,
      target: entry.target as string | null,
      latest: entry.latest as string | null,
      detail: entry.detail,
      releaseAvailable: entry.releaseAvailable,
    }
  })
  const missing = inventory.find((row) => !seen.has(row.id))
  if (missing !== undefined) {
    throw new Error(
      `The shared inventory check did not report inventory row "${missing.id}"; retry the check`,
    )
  }
  return rows
}

/** Split the checked rows into the admissible selection and the rest. */
function selectRows(rows: readonly CheckedRow[]): {
  readonly selected: readonly CheckedRow[]
  readonly skipped: readonly SkippedRow[]
} {
  const selected: CheckedRow[] = []
  const skipped: SkippedRow[] = []
  for (const row of rows) {
    if (row.state === 'update' && row.target !== null) {
      selected.push(row)
    } else {
      skipped.push({ id: row.id, state: row.state, reason: row.detail })
    }
  }
  return { selected, skipped }
}

/** Journal one batch fact: what a run confirmed, lost, or finished. */
async function journalBatch(
  root: string,
  report: DependencyReport,
  phase: 'confirmed' | 'expired' | 'consumed',
  attempt: string | undefined = report.attempt,
): Promise<void> {
  const owner = reportOwner(report)
  await appendJournalEntry(root, {
    kind: 'batch',
    key: `${report.runId}/${report.sha}`,
    phase,
    runId: report.runId,
    owner,
    ...(attempt === undefined ? {} : { attempt }),
    data: {
      sha: report.sha,
      selected: report.selected,
      procedures: report.procedures.map((procedure) => procedure.row),
      deferred: report.deferred.map((item) => item.row),
    },
  })
}

/** Whether every literal one applied procedure wrote is still in the working tree. */
async function procedureIntact(root: string, procedure: ProcedureRecord): Promise<boolean> {
  const pins = procedure.pins ?? []
  if (pins.length === 0) {
    // shortcut: a report written before the literals were recorded is verified by
    // its target version; upgrade when an old report must be resumed exactly.
    for (const path of procedure.documents) {
      let text: string
      try {
        text = await readFile(join(root, path), 'utf8')
      } catch {
        return false
      }
      if (!text.includes(procedure.target)) return false
    }
    return true
  }
  for (const pin of pins) {
    let text: string
    try {
      text = await readFile(join(root, pin.path), 'utf8')
    } catch {
      return false
    }
    if (!carriesPin(text, { find: pin.text, ...(pin.row === undefined ? {} : { row: pin.row }) })) {
      return false
    }
  }
  return true
}

/** The first applied procedure its own working tree no longer carries. */
async function appliedDrift(
  root: string,
  report: DependencyReport,
): Promise<ProcedureRecord | undefined> {
  for (const procedure of report.procedures) {
    if (!(await procedureIntact(root, procedure))) return procedure
  }
  return undefined
}

/** The batch facts a re-check keeps while the working tree still carries them. */
interface CarriedBatch {
  readonly procedures: readonly ProcedureRecord[]
  readonly assessments: readonly AssessmentRecord[]
  readonly deferred: readonly RetirementRecord[]
  readonly gates: readonly GateRecord[]
}

/**
 * Reconcile the previous report against the fetched tree before it is replaced:
 * applied work survives while its exact literals are still present, deferred
 * migrations survive while the inventory still carries their row, and evidence
 * survives only while it still binds the new revision and row values. A gate
 * result survives only over the revision it verified with everything it covered.
 */
async function carriedBatch(
  root: string,
  previous: DependencyReport,
  rows: readonly CheckedRow[],
  sha: string,
  inventory: readonly InventoryRowDocument[],
): Promise<CarriedBatch> {
  const procedures: ProcedureRecord[] = []
  let reverted = false
  const dropped = new Set<string>()
  for (const procedure of previous.procedures) {
    if (await procedureIntact(root, procedure)) procedures.push(procedure)
    else {
      reverted = true
      dropped.add(procedure.row)
    }
  }
  const byRow = new Map(rows.map((row) => [row.id, row]))
  const assessments = previous.assessments.filter((record) => {
    // A pin that moved after it was assessed invalidates the evidence even when
    // the fetched inventory still reports the old pair.
    if (dropped.has(record.row)) return false
    const row = byRow.get(record.row)
    return row !== undefined && 'record' in readAssessment(row, record, sha)
  })
  const known = new Set(inventory.map((row) => row.id))
  const deferred = previous.deferred.filter((item) => known.has(item.row))
  const gates = reverted || procedures.length === 0 || previous.sha !== sha ? [] : previous.gates
  return { procedures, assessments, deferred, gates }
}

/** The `check` action: the shared check, the carried batch, and the selection. */
async function checkAction(
  seams: DependencySeams,
  root: string,
  ownership: BatchOwnership,
  signal?: AbortSignal,
): Promise<RunOutcome> {
  const previous = await readReport(root)
  const inventory = await readInventory(root)
  const before = await readHead(seams.git, root, signal)
  const checked = await seams.check({
    root,
    inventory: inventory.document,
    ...(signal === undefined ? {} : { signal }),
  })
  // A result observed on a different tree is never an update: the batch is
  // bound to the fetched SHA, so a checkout that moved during the check stops
  // the run instead of recording rows from two trees.
  const after = await readHead(seams.git, root, signal)
  if (before !== after) {
    return {
      result: failure(
        'check',
        'stale',
        `The checkout moved from ${before} to ${after} while the inventory was checked; run check again on the fetched tree`,
      ),
      finished: true,
    }
  }
  const rows = checkedRows(checked, inventory.rows)
  const { selected, skipped } = selectRows(rows)
  const at = new Date(seams.now()).toISOString()
  const carried =
    previous === undefined
      ? { procedures: [], assessments: [], deferred: [], gates: [] }
      : await carriedBatch(root, previous, rows, before, inventory.rows)
  const report: DependencyReport = {
    runId: ownership.runId,
    owner: { job: ownership.job, runId: ownership.runId },
    attempt: ownership.attempt,
    fetchedAt: at,
    date: at.slice(0, 10),
    sha: before,
    checkedAt: typeof checked.checkedAt === 'string' ? checked.checkedAt : at,
    rows,
    selected: selected.map((row) => row.id),
    skipped,
    assessments: carried.assessments,
    deferred: carried.deferred,
    procedures: carried.procedures,
    gates: carried.gates,
    pullRequest: null,
  }
  // A stale attempt never writes into the batch: the lease must still be this
  // exact acquisition before the handoff and the report are written.
  if (!(await stillOwns(root, seams, ownership))) return leaseLost('check')
  // A competing owner's batch survives on record as expired before this one is
  // confirmed and replaces the report; a repeated check by the same owner is
  // the same batch under a new attempt.
  if (previous !== undefined && reportOwner(previous).runId !== ownership.runId) {
    await journalBatch(root, previous, 'expired')
  }
  await writeReport(root, report)
  await journalBatch(root, report, 'confirmed')
  return {
    result: success('check', {
      sha: before,
      complete: checked.complete === true,
      selected: selected.map((row) => ({
        id: row.id,
        current: row.current,
        target: row.target,
      })),
      skipped,
      report: dependencyReportFile(root),
    }),
    // The run owns its selection until prepare and open finish it.
    finished: false,
  }
}

/** The row's checked value pair, or one remedy when it is not a usable update. */
function updatePair(
  report: DependencyReport,
  id: string,
): { readonly current: string; readonly target: string } | { readonly remedy: string } {
  const row = report.rows.find((entry) => entry.id === id)
  if (row === undefined) {
    return {
      remedy: `The report selects row "${id}" but carries no checked state for it; run action "check" again`,
    }
  }
  if (row.current === null || row.target === null) {
    return {
      remedy: `Row "${id}" was selected without a checked current value and target; run action "check" again`,
    }
  }
  return { current: row.current, target: row.target }
}

/** Read one finding; `undefined` means its decision is not `retire` or `retain`. */
function readFinding(value: unknown, row: string): FindingRecord | string {
  if (!isRecord(value))
    return `Row "${row}" has a finding that is not an object; record its capability and decision`
  const text = (field: string): string | undefined =>
    typeof value[field] === 'string' && (value[field] as string).trim() !== ''
      ? (value[field] as string)
      : undefined
  const capability = text('capability')
  if (capability === undefined)
    return `Row "${row}" has a finding without a capability; name the upstream capability`
  const local = text('local')
  if (local === undefined) {
    return `Row "${row}" finding "${capability}" names no local implementation; name the plugin or module it compares`
  }
  const rationale = text('rationale')
  if (rationale === undefined) {
    return `Row "${row}" finding "${capability}" has no rationale; record why the decision holds`
  }
  const decision = typeof value.decision === 'string' ? value.decision : ''
  if (decision !== 'retire' && decision !== 'retain') {
    return `Row "${row}" finding "${capability}" has no decision; record retire or retain with its rationale`
  }
  const optional = text('replacement')
  const gap = text('gap')
  const evidence = text('evidence')
  const change = text('change')
  const pullRequest = value.pullRequest
  if (
    pullRequest !== undefined &&
    (!Number.isSafeInteger(pullRequest) || (pullRequest as number) <= 0)
  ) {
    return `Row "${row}" finding "${capability}" has an unreadable pull request number`
  }
  if (decision === 'retire' && optional === undefined) {
    return `Row "${row}" finding "${capability}" retires "${local}" without a replacement; record what replaces it`
  }
  if (decision === 'retain' && (gap === undefined || evidence === undefined)) {
    return `Row "${row}" finding "${capability}" keeps "${local}" without a demonstrated gap; record the required workflow upstream lacks and its evidence`
  }
  return {
    capability,
    local,
    decision,
    rationale,
    ...(optional === undefined ? {} : { replacement: optional }),
    ...(gap === undefined ? {} : { gap }),
    ...(evidence === undefined ? {} : { evidence }),
    ...(change === undefined ? {} : { change }),
    ...(pullRequest === undefined ? {} : { pullRequest: pullRequest as number }),
  }
}

/** Read one assessment record for a selected row, with its sources and comparison. */
function readAssessment(
  row: CheckedRow,
  value: unknown,
  sha: string,
): { readonly record: AssessmentRecord } | { readonly remedy: string } {
  if (!isRecord(value)) return { remedy: `The assessment for row "${row.id}" must be an object` }
  const source = (field: string): string | undefined =>
    typeof value[field] === 'string' ? (value[field] as string) : undefined
  const boundSha = source('sha')
  const current = source('current')
  const target = source('target')
  if (boundSha !== sha) {
    return {
      remedy: `Row "${row.id}" assessment binds fetched sha ${String(boundSha)}; the fetched tree is ${sha}. Redo the research on this tree`,
    }
  }
  if (current !== row.current) {
    return {
      remedy: `Row "${row.id}" assessment binds current value ${String(current)}; the selection has ${String(row.current)}. Redo the research`,
    }
  }
  if (target !== row.target) {
    return {
      remedy: `Row "${row.id}" assessment binds target ${String(target)}; the selection has ${String(row.target)}. Redo the research`,
    }
  }
  const sources = Array.isArray(value.sources)
    ? value.sources.filter(
        (entry): entry is string => typeof entry === 'string' && entry.trim() !== '',
      )
    : []
  if (sources.length === 0) {
    return {
      remedy: `Row "${row.id}" (${String(row.current)} -> ${String(row.target)}) assessment has no source; record the release notes, changelog, documentation, or source diff it compared`,
    }
  }
  const rawFindings = value.findings === undefined ? [] : value.findings
  if (!Array.isArray(rawFindings)) {
    return { remedy: `Row "${row.id}" assessment findings must be a list` }
  }
  const findings: FindingRecord[] = []
  for (const raw of rawFindings) {
    const finding = readFinding(raw, row.id)
    if (typeof finding === 'string') return { remedy: finding }
    findings.push(finding)
  }
  const comparison = value.comparison
  if (comparison === 'no-overlap') {
    if (findings.length > 0) {
      return {
        remedy: `Row "${row.id}" records no-overlap and ${String(findings.length)} finding(s); record each finding's decision or record no-overlap alone`,
      }
    }
    return {
      record: {
        row: row.id,
        sha,
        current: current ?? '',
        target: target ?? '',
        sources,
        comparison,
        findings,
      },
    }
  }
  if (comparison === 'findings') {
    if (findings.length === 0) {
      return {
        remedy: `Row "${row.id}" records findings and none is listed; record no-overlap or one decision per finding`,
      }
    }
    return {
      record: {
        row: row.id,
        sha,
        current: current ?? '',
        target: target ?? '',
        sources,
        comparison,
        findings,
      },
    }
  }
  return {
    remedy: `Row "${row.id}" assessment must record "no-overlap" or "findings"; neither is present`,
  }
}

/**
 * Resolve one assessment per selected row: the skill's fresh record wins, a
 * persisted record is reused only while it still binds the same SHA, row,
 * current value, and target, and anything else blocks the whole batch.
 */
function resolveAssessments(
  report: DependencyReport,
  input: readonly unknown[] | undefined,
): { readonly records: readonly AssessmentRecord[] } | { readonly remedy: string } {
  const byRow = new Map(report.rows.map((row) => [row.id, row]))
  const fresh = new Map<string, AssessmentRecord>()
  for (const [index, value] of (input ?? []).entries()) {
    if (!isRecord(value) || typeof value.row !== 'string') {
      return {
        remedy: `Assessment ${String(index + 1)} names no row id; record each assessment for one selected row`,
      }
    }
    const id = value.row
    const row = byRow.get(id)
    if (row === undefined || !report.selected.includes(id)) continue
    if (fresh.has(id)) {
      return { remedy: `Row "${id}" carries two assessments; keep one per row` }
    }
    const read = readAssessment(row, value, report.sha)
    if ('remedy' in read) return { remedy: read.remedy }
    fresh.set(id, read.record)
  }
  const persisted = new Map(report.assessments.map((record) => [record.row, record]))
  const records: AssessmentRecord[] = []
  for (const id of report.selected) {
    const row = byRow.get(id)
    if (row === undefined) {
      return {
        remedy: `The report selects row "${id}" but carries no checked state; run action "check" again`,
      }
    }
    const record = fresh.get(id) ?? persisted.get(id)
    if (record === undefined) {
      return {
        remedy: `Row "${id}" (${String(row.current)} -> ${String(row.target)}) has no upstream-replacement assessment; review the upstream changes and record its sources plus no-overlap or one decision per finding`,
      }
    }
    const read = readAssessment(row, record, report.sha)
    if ('remedy' in read) return { remedy: read.remedy }
    records.push(read.record)
  }
  return { records }
}

/** Every row deferred by a retirement, including the dependent rows. */
function deferredRowIds(deferred: readonly RetirementRecord[]): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const item of deferred) {
    ids.add(item.row)
    for (const row of item.deferredRows) ids.add(row)
  }
  return ids
}

/** The retirement key of one finding: one item per row, plugin, and capability. */
function retirementKey(item: {
  readonly row: string
  readonly plugin: string
  readonly capability: string
}): string {
  return `${item.row}\u0000${item.plugin}\u0000${item.capability}`
}

/** Route every `retire` finding out of the routine batch and record its migration. */
function routeRetirements(
  report: DependencyReport,
  assessment: AssessmentRecord,
): readonly RetirementRecord[] {
  const retirement = assessment.findings.filter((finding) => finding.decision === 'retire')
  if (retirement.length === 0) return []
  const dependents = (DEPENDENTS.get(assessment.row) ?? []).filter((id) =>
    report.rows.some((row) => row.id === id),
  )
  return retirement.map((finding) => {
    const change = finding.change
    const item: RetirementRecord = {
      row: assessment.row,
      plugin: finding.local,
      capability: finding.capability,
      replacement: finding.replacement ?? '',
      rationale: finding.rationale,
      ...(change === undefined ? {} : { change }),
      ...(finding.pullRequest === undefined ? {} : { pullRequest: finding.pullRequest }),
      migration:
        change === undefined
          ? `Retire \`${finding.local}\` through one new OpenSpec change and remove the duplicate implementation.`
          : `Retire \`${finding.local}\` through the existing OpenSpec change \`${change}\`; no second change is created.`,
      verification: `Verify \`${finding.replacement ?? 'the replacement'}\` covers \`${finding.capability}\` on every supported platform and bundle selection, then verify the removed duplicate no longer loads.`,
      nextAction:
        change === undefined
          ? `Open one OpenSpec change for the migration; reuse existing work when it already covers it.`
          : `Use the existing OpenSpec change \`${change}\`; the dependency batch does not create another one.`,
      status: 'pending',
      deferredRows: dependents,
    }
    return item
  })
}

/** One planned owning-document replacement. */
interface PlannedEdit {
  readonly find: string
  readonly replace: string
  readonly row?: string
}

/** Replace one literal occurrence, optionally inside one inventory row block. */
function replaceOnce(text: string, edit: PlannedEdit, label: string): string {
  if (edit.find === '') throw new Error(`The ${label} edit is empty; check the procedure table`)
  let offset = 0
  let scope = text
  if (edit.row !== undefined) {
    const marker = `  - id: ${edit.row}\n`
    const start = text.indexOf(marker)
    if (start === -1) throw new Error(`${label} has no row block "${edit.row}"`)
    const next = text.indexOf('\n  - id: ', start + marker.length)
    const end = next === -1 ? text.length : next + 1
    offset = start
    scope = text.slice(start, end)
  }
  const first = scope.indexOf(edit.find)
  if (first === -1) {
    throw new Error(
      `${label} no longer carries ${JSON.stringify(edit.find)}; the pin is not where its row says it is. Re-run check on the fetched tree`,
    )
  }
  if (scope.indexOf(edit.find, first + edit.find.length) !== -1) {
    throw new Error(
      `${label} carries ${JSON.stringify(edit.find)} more than once; the pin cannot be identified. Re-run check on the fetched tree`,
    )
  }
  const at = offset + first
  return text.slice(0, at) + edit.replace + text.slice(at + edit.find.length)
}

/** Whether one literal is present, optionally inside one inventory row block. */
function carriesPin(text: string, pin: { readonly find: string; readonly row?: string }): boolean {
  if (pin.row === undefined) return text.includes(pin.find)
  const marker = `  - id: ${pin.row}\n`
  const start = text.indexOf(marker)
  if (start === -1) return false
  const next = text.indexOf('\n  - id: ', start + marker.length)
  const end = next === -1 ? text.length : next + 1
  return text.slice(start, end).includes(pin.find)
}

/** One routine row ready to write. */
interface PlannedRow {
  readonly row: string
  readonly target: string
  readonly documents: readonly string[]
  readonly commands: readonly string[]
  readonly pins: readonly AppliedPin[]
}

/** Plan every routine row's documents before any file is written. */
async function planEdits(
  root: string,
  report: DependencyReport,
  routine: readonly string[],
): Promise<
  | { readonly files: Map<string, string>; readonly rows: readonly PlannedRow[] }
  | { readonly remedy: string }
> {
  const files = new Map<string, string>()
  const rows: PlannedRow[] = []
  const readDocument = async (path: string): Promise<string> => {
    const cached = files.get(path)
    if (cached !== undefined) return cached
    try {
      return await readFile(join(root, path), 'utf8')
    } catch {
      throw new Error(`The fetched tree has no readable ${path}; restore it and re-run check`)
    }
  }
  try {
    for (const id of routine) {
      const procedure = PROCEDURES.get(id)
      if (procedure === undefined) throw new Error(`Row "${id}" has no Host-owned update procedure`)
      const pair = updatePair(report, id)
      if ('remedy' in pair) throw new Error(pair.remedy)
      const documents = new Set<string>()
      const pins: AppliedPin[] = []
      for (const pin of procedure.documents ?? []) {
        const text = await readDocument(pin.path)
        const replacement = `${pin.before}${pair.target}${pin.after}`
        files.set(
          pin.path,
          replaceOnce(
            text,
            {
              find: `${pin.before}${pair.current}${pin.after}`,
              replace: replacement,
            },
            pin.path,
          ),
        )
        documents.add(pin.path)
        pins.push({ path: pin.path, text: replacement })
      }
      for (const pin of procedure.inventory ?? []) {
        const from = pin.from ?? id
        const source = updatePair(report, from)
        if ('remedy' in source) throw new Error(source.remedy)
        const text = await readDocument(INVENTORY_DOCUMENT)
        const replacement = `${pin.before}${source.target}${pin.after}`
        files.set(
          INVENTORY_DOCUMENT,
          replaceOnce(
            text,
            {
              find: `${pin.before}${source.current}${pin.after}`,
              replace: replacement,
              row: pin.row,
            },
            INVENTORY_DOCUMENT,
          ),
        )
        documents.add(INVENTORY_DOCUMENT)
        pins.push({ path: INVENTORY_DOCUMENT, text: replacement, row: pin.row })
      }
      rows.push({
        row: id,
        target: pair.target,
        documents: [...documents],
        commands: procedure.steps.map((step) => `pnpm ${STEP_ARGUMENTS[step].join(' ')}`),
        pins,
      })
    }
  } catch (error) {
    return { remedy: messageOf(error) }
  }
  return { files, rows }
}

/** Write every planned document only after the whole batch planned cleanly. */
async function writeDocuments(root: string, files: Map<string, string>): Promise<void> {
  for (const [path, text] of files) {
    await writeFile(join(root, path), text, 'utf8')
  }
}

/** Run one pnpm step in the checkout. */
async function runStep(
  run: CommandRunner,
  root: string,
  step: Step,
  signal?: AbortSignal,
): Promise<{ readonly command: string; readonly exitCode: number; readonly firstError?: string }> {
  const invocation = commandInvocation('pnpm', [...STEP_ARGUMENTS[step]])
  const result = await run.run(invocation.command, invocation.args, {
    cwd: root,
    ...(signal === undefined ? {} : { signal }),
  })
  const firstError =
    result.exitCode === 0 ? undefined : firstLine(result.stderr) || firstLine(result.stdout)
  return {
    command: `pnpm ${STEP_ARGUMENTS[step].join(' ')}`,
    exitCode: result.exitCode,
    ...(firstError === undefined || firstError === '' ? {} : { firstError }),
  }
}

/** The first applied row whose resolved evidence differs from the one it ran under. */
function reappliedAssessment(
  report: DependencyReport,
  records: readonly AssessmentRecord[],
): string | undefined {
  const applied = new Set(report.procedures.map((procedure) => procedure.row))
  if (applied.size === 0) return undefined
  const stored = new Map(report.assessments.map((record) => [record.row, record]))
  for (const record of records) {
    if (!applied.has(record.row)) continue
    const before = stored.get(record.row)
    if (before === undefined || JSON.stringify(before) !== JSON.stringify(record)) {
      return `Row "${record.row}" already carries an applied procedure under different evidence; restore the prepared documents and run action "check" again before re-assessing it`
    }
  }
  return undefined
}

/** The one remedy for an applied procedure the working tree no longer carries. */
function driftRemedy(procedure: ProcedureRecord): string {
  return `The working tree no longer carries the prepared ${procedure.target} of row "${procedure.row}"; restore the prepared documents or run action "check" again`
}

/** The `prepare` action: assessments, retirement routing, then routine rows. */
async function prepareAction(
  seams: DependencySeams,
  root: string,
  ownership: BatchOwnership,
  input: readonly unknown[] | undefined,
  signal?: AbortSignal,
): Promise<RunOutcome> {
  const report = await readReport(root)
  if (report === undefined) {
    return {
      result: failure(
        'prepare',
        'report',
        'No dependency check is recorded in this checkout; run action "check" first',
      ),
      finished: true,
    }
  }
  const head = await readHead(seams.git, root, signal)
  if (head !== report.sha) {
    return {
      result: failure(
        'prepare',
        'stale',
        `The checkout HEAD moved from ${report.sha} to ${head}; run action "check" again so the report matches the fetched tree`,
      ),
      finished: true,
    }
  }
  // An applied procedure is only resumable while the exact literals it wrote
  // are still in the tree; a changed pin must be reconciled, never published.
  const drift = await appliedDrift(root, report)
  if (drift !== undefined) {
    return { result: failure('prepare', 'tree', driftRemedy(drift)), finished: false }
  }
  const resolved = resolveAssessments(report, input)
  if ('remedy' in resolved) {
    return { result: failure('prepare', 'assessment', resolved.remedy), finished: false }
  }
  const reapplied = reappliedAssessment(report, resolved.records)
  if (reapplied !== undefined) {
    return { result: failure('prepare', 'assessment', reapplied), finished: false }
  }

  // Retirements keep the record they already have: a resumed run never appends
  // a second item for the same finding, and an existing change is linked, never
  // recreated.
  const deferred = [...report.deferred]
  const known = new Set(deferred.map((item) => retirementKey(item)))
  const deferredRows = new Set(deferredRowIds(deferred))
  for (const assessment of resolved.records) {
    for (const item of routeRetirements(report, assessment)) {
      deferredRows.add(item.row)
      for (const row of item.deferredRows) deferredRows.add(row)
      const key = retirementKey(item)
      if (known.has(key)) continue
      known.add(key)
      deferred.push(item)
    }
  }

  const routine = report.selected.filter((id) => !deferredRows.has(id))
  const unsupported = routine.find((id) => !PROCEDURES.has(id))
  if (unsupported !== undefined) {
    return {
      result: failure(
        'prepare',
        'procedure',
        `Row "${unsupported}" has no Host-owned update procedure; add one to the dependency tool before the batch runs`,
      ),
      finished: false,
    }
  }
  const appliedRows = new Set(report.procedures.map((procedure) => procedure.row))
  const pending = routine.filter((id) => !appliedRows.has(id))
  const failedGates = report.gates.some((gate) => gate.exitCode !== 0)
  // A retry after a failed command re-runs the gate even though every edit is
  // already applied; a resumed run with green gates applies nothing.
  const runGate =
    routine.length > 0 && (pending.length > 0 || failedGates || report.gates.length === 0)

  // With no routine row left there is no retry path: a carried failed gate or
  // an applied procedure without its gate result is never completed silently.
  if (routine.length === 0) {
    const failed = report.gates.find((gate) => gate.exitCode !== 0)
    if (failed !== undefined) {
      return {
        result: failure(
          'prepare',
          'gate',
          `\`${failed.command}\` exited ${String(failed.exitCode)}${failed.firstError === undefined ? '' : `: ${failed.firstError}`}; no batch may complete until every gate passes`,
        ),
        finished: false,
      }
    }
    if (report.procedures.length > 0 && report.gates.length === 0) {
      return {
        result: failure(
          'prepare',
          'gate',
          'The row procedures recorded no gate; run action "prepare" so the publication gate has a result',
        ),
        finished: false,
      }
    }
  }

  // The assessments are the gate on every procedure: persist them first, so a
  // command failure or a later restart still reads the evidence they ran on.
  const assessed: DependencyReport = {
    ...report,
    owner: { job: ownership.job, runId: ownership.runId },
    attempt: ownership.attempt,
    assessments: resolved.records,
    deferred,
  }
  // A new owner takes an expired batch over here only through a journaled
  // handoff; the previous owner's last report is recorded expired before the
  // report is rewritten under this attempt.
  if (!(await stillOwns(root, seams, ownership))) return leaseLost('prepare')
  if (reportOwner(report).runId !== ownership.runId) {
    await journalBatch(root, report, 'expired')
  }
  const assessedLost = await ownedReportWrite(root, seams, ownership, 'prepare', assessed)
  if (assessedLost !== undefined) return assessedLost
  if (!runGate) {
    const completedAt =
      report.completedAt ?? (routine.length === 0 ? new Date(seams.now()).toISOString() : undefined)
    if (completedAt !== undefined) {
      const completed: DependencyReport = { ...assessed, completedAt }
      const completedLost = await ownedReportWrite(root, seams, ownership, 'prepare', completed)
      if (completedLost !== undefined) return completedLost
      if (!(await stillOwns(root, seams, ownership))) return leaseLost('prepare')
      await journalBatch(root, completed, 'consumed', ownership.attempt)
      return {
        result: success('prepare', {
          sha: report.sha,
          applied: [],
          deferred,
          skipped: report.skipped,
          completed: true,
          ready: routine.length > 0,
          report: dependencyReportFile(root),
        }),
        finished: true,
      }
    }
    return {
      result: success('prepare', {
        sha: report.sha,
        applied: [],
        deferred,
        skipped: report.skipped,
        completed: false,
        ready: routine.length > 0,
        report: dependencyReportFile(root),
      }),
      finished: false,
    }
  }

  const plan = await planEdits(root, report, pending)
  if ('remedy' in plan) return { result: failure('prepare', 'edit', plan.remedy), finished: false }
  if (!(await stillOwns(root, seams, ownership))) return leaseLost('prepare')
  await writeDocuments(root, plan.files)

  // Record the applied rows before the commands run: a failing gate leaves the
  // working tree and the report naming exactly what was applied.
  const procedures: ProcedureRecord[] = [
    ...report.procedures,
    ...plan.rows.map((row) => ({
      row: row.row,
      target: row.target,
      documents: row.documents,
      commands: row.commands,
      pins: row.pins,
    })),
  ]
  const staged: DependencyReport = { ...assessed, procedures }
  const stagedLost = await ownedReportWrite(root, seams, ownership, 'prepare', staged)
  if (stagedLost !== undefined) return stagedLost

  // The gate covers every applied row, including the rows an earlier run
  // applied and a re-check carried: the commands are idempotent and the
  // verification must see the whole tree.
  const needed = new Set(procedures.flatMap((row) => PROCEDURES.get(row.row)?.steps ?? []))
  const gates: GateRecord[] = []
  for (const step of STEPS) {
    if (!needed.has(step)) continue
    if (!(await stillOwns(root, seams, ownership))) return leaseLost('prepare')
    const gate = await runStep(seams.run, root, step, signal)
    gates.push(gate)
    if (gate.exitCode !== 0) {
      const failedLost = await ownedReportWrite(root, seams, ownership, 'prepare', {
        ...staged,
        gates,
      })
      if (failedLost !== undefined) return failedLost
      return {
        result: failure(
          'prepare',
          'command',
          `\`${gate.command}\` exited ${String(gate.exitCode)}${gate.firstError === undefined ? '' : `: ${gate.firstError}`}; the applied edits stay in the working tree and no pull request may open`,
        ),
        finished: false,
      }
    }
  }
  const finalReport: DependencyReport = { ...staged, gates }
  const finalLost = await ownedReportWrite(root, seams, ownership, 'prepare', finalReport)
  if (finalLost !== undefined) return finalLost
  return {
    result: success('prepare', {
      sha: report.sha,
      applied: plan.rows.map((row) => ({
        row: row.row,
        target: row.target,
        documents: row.documents,
        commands: row.commands,
      })),
      deferred,
      skipped: report.skipped,
      completed: finalReport.completedAt !== undefined,
      ready: routine.length > 0,
      report: dependencyReportFile(root),
    }),
    finished: false,
  }
}

/** Revalidate every persisted assessment against the report before publication. */
function storedAssessments(report: DependencyReport): string | undefined {
  const byRow = new Map(report.assessments.map((record) => [record.row, record]))
  for (const id of report.selected) {
    const row = report.rows.find((entry) => entry.id === id)
    if (row === undefined)
      return `The report selects row "${id}" but carries no checked state; run action "check" again`
    const record = byRow.get(id)
    if (record === undefined) {
      return `Row "${id}" has no recorded upstream-replacement assessment; run action "prepare" with fresh evidence`
    }
    const read = readAssessment(row, record, report.sha)
    if ('remedy' in read) return read.remedy
  }
  return undefined
}

/**
 * The open dependency pull request, if one already exists. Its branch prefix
 * identifies it, never a label: renaming `labels.dependencies` must not hide an
 * open pull request. `gh` pages the list itself up to the limit.
 *
 * shortcut: 1000 open pull requests is the page bound; upgrade when a
 * repository can exceed it with one of ours.
 */
async function findOpenPullRequest(
  seams: DependencySeams,
  root: string,
  signal?: AbortSignal,
): Promise<
  | { readonly open: false }
  | { readonly open: true; readonly number: number; readonly branch: string }
  | { readonly remedy: string }
> {
  const result = await seams.gh.run(
    'gh',
    ['pr', 'list', '--state', 'open', '--limit', '1000', '--json', 'number,headRefName'],
    { cwd: root, ...(signal === undefined ? {} : { signal }) },
  )
  if (result.exitCode !== 0) {
    return {
      remedy: `Run \`gh pr list --state open\` in the automation checkout; the open dependency pull requests could not be read: ${firstLine(result.stderr)}`,
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    return {
      remedy: 'The GitHub CLI answered with no readable pull request list; retry action "open"',
    }
  }
  if (!Array.isArray(parsed)) {
    return {
      remedy: 'The GitHub CLI answered with no readable pull request list; retry action "open"',
    }
  }
  for (const entry of parsed) {
    if (!isRecord(entry)) continue
    const branch = entry.headRefName
    const number = entry.number
    if (
      typeof branch === 'string' &&
      branch.startsWith(BRANCH_PREFIX) &&
      typeof number === 'number'
    ) {
      return { open: true, number, branch }
    }
  }
  return { open: false }
}

/** The `open` action: every guard that must hold before publication. */
async function openAction(
  seams: DependencySeams,
  root: string,
  ownership: BatchOwnership,
  signal?: AbortSignal,
): Promise<RunOutcome> {
  const report = await readReport(root)
  if (report === undefined) {
    return {
      result: failure(
        'open',
        'report',
        'No dependency check is recorded in this checkout; run action "check" first',
      ),
      finished: true,
    }
  }
  const head = await readHead(seams.git, root, signal)
  if (head !== report.sha) {
    return {
      result: failure(
        'open',
        'stale',
        `The checkout HEAD moved from ${report.sha} to ${head}; run action "check" and "prepare" again so the report matches the fetched tree`,
      ),
      finished: true,
    }
  }
  // Published evidence must still describe the working tree: a pin edited after
  // prepare invalidates the recorded gate and the recorded version.
  const drift = await appliedDrift(root, report)
  if (drift !== undefined) {
    return { result: failure('open', 'tree', driftRemedy(drift)), finished: false }
  }
  const deferredRows = deferredRowIds(report.deferred)
  // One row is either an applied update or a deferred retirement, never both.
  const both = report.procedures.find((procedure) => deferredRows.has(procedure.row))
  if (both !== undefined) {
    return {
      result: failure(
        'open',
        'deferred',
        `Row "${both.row}" carries an applied procedure and a deferred retirement; restore the prepared documents and run action "check" again`,
      ),
      finished: false,
    }
  }
  // A carried gate result describes the tree even when the re-check no longer
  // selects its row: a failed gate with no routine row left still blocks, and an
  // applied procedure without any gate result is incomplete evidence.
  const failed = report.gates.find((gate) => gate.exitCode !== 0)
  if (failed !== undefined) {
    return {
      result: failure(
        'open',
        'gate',
        `\`${failed.command}\` exited ${String(failed.exitCode)}${failed.firstError === undefined ? '' : `: ${failed.firstError}`}; no pull request may open until every gate passes`,
      ),
      finished: false,
    }
  }
  if (report.procedures.length > 0 && report.gates.length === 0) {
    return {
      result: failure(
        'open',
        'gate',
        'The row procedures recorded no gate; run action "prepare" so the publication gate has a result',
      ),
      finished: false,
    }
  }
  const routine = report.selected.filter((id) => !deferredRows.has(id))
  const unsupported = routine.find((id) => !PROCEDURES.has(id))
  if (unsupported !== undefined) {
    return {
      result: failure(
        'open',
        'procedure',
        `Row "${unsupported}" has no Host-owned update procedure; add one before the batch is published`,
      ),
      finished: false,
    }
  }
  const assessment = storedAssessments(report)
  if (assessment !== undefined) {
    return { result: failure('open', 'assessment', assessment), finished: false }
  }

  const appliedRows = new Set(report.procedures.map((procedure) => procedure.row))
  const unapplied = routine.find((id) => !appliedRows.has(id))
  if (unapplied !== undefined) {
    return {
      result: failure(
        'open',
        'prepare',
        `Row "${unapplied}" was selected but no procedure has been applied; run action "prepare"`,
      ),
      finished: false,
    }
  }
  if (routine.length === 0) {
    if (!(await stillOwns(root, seams, ownership))) return leaseLost('open')
    await journalBatch(
      root,
      await handedOff(root, report, ownership),
      'consumed',
      ownership.attempt,
    )
    return {
      result: success('open', {
        sha: report.sha,
        ready: false,
        completed: report.completedAt !== undefined,
        pullRequest: null,
        deferred: report.deferred,
        note: 'No routine row remains; the report carries each retirement as its own pending item and no pull request is opened',
      }),
      finished: true,
    }
  }
  const existing = await findOpenPullRequest(seams, root, signal)
  if ('remedy' in existing) {
    return { result: failure('open', 'github', existing.remedy), finished: false }
  }
  if (existing.open) {
    return {
      result: failure(
        'open',
        'pull-request',
        `Dependency pull request #${String(existing.number)} on \`${existing.branch}\` is already open; close or merge it before the next batch`,
      ),
      finished: false,
    }
  }
  if (!(await stillOwns(root, seams, ownership))) return leaseLost('open')
  await journalBatch(root, await handedOff(root, report, ownership), 'consumed', ownership.attempt)
  return {
    result: success('open', {
      sha: report.sha,
      ready: true,
      completed: false,
      pullRequest: null,
      selected: report.selected,
      applied: report.procedures,
      deferred: report.deferred,
      note: 'Every guard passed; the aggregated pull request itself is created by the publication path',
    }),
    finished: true,
  }
}

/** One run under the dependency lease and the checkout lock. */
async function withRun(
  seams: DependencySeams,
  root: string,
  runId: string,
  options: {
    readonly expectedBranch?: string
    readonly waitSeconds?: number
    readonly ttlMinutes?: number
    readonly signal?: AbortSignal
  },
  action: (ownership: BatchOwnership, signal: AbortSignal | undefined) => Promise<RunOutcome>,
): Promise<Result> {
  const ttlMinutes =
    options.ttlMinutes !== undefined && options.ttlMinutes > 0 ? options.ttlMinutes : 30
  const ttlMs = ttlMinutes * 60_000
  // An expired lease authorizes no dependent action until its expiration is
  // reconciled. The dependency job journals no claim, dispatch, or publication,
  // so its own batch expiry consumes here; external work under the same run id
  // belongs to another job and is never confirmed from this tool.
  const previous = await readLease(root, JOB, seams.now)
  if (previous !== undefined && !previous.active) {
    const reconciled = await reconcileExpiration(root, {
      clock: seams.now,
      confirm: async () => false,
    })
    const stuck = reconciled.unreconciled.find(
      (item) =>
        item.fact.kind === 'lease' &&
        item.fact.key === `${JOB}/${previous.lease.runId}` &&
        (item.fact.attempt ?? '') === previous.lease.attempt,
    )
    if (stuck !== undefined) {
      const work = stuck.unfinished.map((item) => `${item.kind} "${item.key}"`).join(', ')
      return failure(
        'run',
        'expired',
        `The expired dependency lease of run "${previous.lease.runId}" still carries unfinished work (${work}); settle it through its owning tool before another dependency action`,
      )
    }
  }
  const lease = await acquireLease({
    root,
    job: JOB,
    runId,
    ttlMs,
    now: seams.now,
  })
  if (!lease.acquired) {
    if (lease.expired === true) {
      return failure(
        'run',
        'expired',
        `The dependency lease of run "${lease.lease.runId}" expired and its unfinished work was not reconciled; settle it and retry`,
      )
    }
    return failure(
      'run',
      'lease',
      `The dependency update lease is held by run "${lease.lease.runId}"; wait for it to finish or expire`,
    )
  }
  const ownership: BatchOwnership = { job: JOB, runId, attempt: lease.lease.attempt }
  const waitMs =
    options.waitSeconds !== undefined && options.waitSeconds >= 0 ? options.waitSeconds * 1000 : 0
  const lock = await withCheckoutLock(
    {
      root,
      job: JOB,
      runId,
      git: seams.git,
      ttlMs,
      waitMs,
      pollMs: 200,
      now: seams.now,
      ...(options.expectedBranch === undefined ? {} : { expectedBranch: options.expectedBranch }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
    async (branch) => ({ branch, outcome: await action(ownership, options.signal) }),
  )
  if (!lock.acquired) {
    // The checkout was never touched, so this run owns no batch to hold.
    await releaseLease(root, JOB, runId, ownership.attempt, seams.now)
    if (lock.reason === 'branch') {
      return failure(
        'run',
        'branch',
        `The dependency checkout is on "${lock.branch}", not the expected "${lock.expected}"; check out the expected branch and retry`,
      )
    }
    return failure(
      'run',
      'lock',
      `The checkout lock is held${lock.holder === undefined ? '' : ` by run "${lock.holder.runId}"`}; wait for it to be released and retry`,
    )
  }
  // The lease covers the whole batch: check, prepare, and open are one run's
  // work, so only a finished batch (or a dead run's expiry) frees the slot.
  if (lock.value.outcome.finished) {
    await releaseLease(root, JOB, runId, ownership.attempt, seams.now)
  }
  // The branch is read only after the lock is acquired; the result carries it
  // so the run can prove which branch the procedures edited.
  return { ...lock.value.outcome.result, branch: lock.value.branch }
}

/**
 * Build the `backlog_dependency` tool. Every action holds the dependency lease
 * and the one checkout lock; nothing runs at registration.
 */
export function buildDependencyTool(seams: DependencySeams): ToolDefinition {
  return {
    name: 'backlog_dependency',
    description:
      'Run one dependency update batch in the automation checkout. "check" evaluates the fetched inventory through the shared read-only contract and records every row, the selected updates, and the skipped rows. "prepare" validates the skill\'s upstream-replacement assessments for the whole selection, persists them before any procedure, defers every retire finding and its dependent rows to the normal OpenSpec process, and applies only the remaining supported row procedures. "open" refuses an unsupported row, stale or incomplete evidence, an already-open dependency pull request, or a failed gate; it never creates the pull request. Every action holds the dependency lease and the one checkout lock.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['check', 'prepare', 'open'],
        description: 'Which dependency batch action to run.',
      },
      runId: { type: 'string', required: true, description: 'This run identity.' },
      assessments: {
        type: 'array',
        items: { type: 'object', additionalProperties: true },
        description:
          'One upstream-replacement assessment per selected row for "prepare": row, sha, current, target, source references, and either "no-overlap" or one retire or retain decision per finding.',
      },
      expectedBranch: {
        type: 'string',
        description: 'Branch to expect after acquiring the checkout lock.',
      },
      waitSeconds: {
        type: 'integer',
        description: 'How long to wait for a busy checkout lock; defaults to 0.',
      },
      ttlMinutes: {
        type: 'integer',
        description: 'Lease and lock lifetime in minutes; defaults to 30.',
      },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      const record = (typeof args === 'object' && args !== null ? args : {}) as Record<
        string,
        unknown
      >
      const action = typeof record.action === 'string' ? record.action : ''
      if (!['check', 'prepare', 'open'].includes(action)) {
        throw new Error('backlog dependency: action must be check, prepare, or open')
      }
      const runId = typeof record.runId === 'string' ? record.runId.trim() : ''
      if (runId === '') {
        throw new Error(
          'backlog dependency: a runId is required; a run owns the dependency lease and the checkout lock',
        )
      }
      const assessments = Array.isArray(record.assessments) ? record.assessments : undefined
      if (action === 'prepare' && record.assessments !== undefined && assessments === undefined) {
        throw new Error('backlog dependency: assessments must be a list')
      }
      const root = seams.resolveRoot(exec)
      // The owner's main checkout is never a dependency workspace: the recorded
      // bootstrap binding proves this root is the automation checkout before the
      // lease is taken and before any document is written.
      const binding = await readTaskBinding(root)
      if (binding === undefined || !samePath(binding.checkout, root)) {
        return {
          ...failure(
            'run',
            'binding',
            'Run the dependency job in the automation checkout recorded by "backlog_admin" with action "bootstrap"; this working root is not that checkout',
          ),
          action,
        }
      }
      const options = {
        ...(typeof record.expectedBranch === 'string'
          ? { expectedBranch: record.expectedBranch }
          : {}),
        ...(typeof record.waitSeconds === 'number' ? { waitSeconds: record.waitSeconds } : {}),
        ...(typeof record.ttlMinutes === 'number' ? { ttlMinutes: record.ttlMinutes } : {}),
        ...(exec.signal === undefined ? {} : { signal: exec.signal }),
      }
      const outcome = await withRun(seams, root, runId, options, async (ownership, signal) => {
        if (action === 'check') return checkAction(seams, root, ownership, signal)
        if (action === 'prepare') return prepareAction(seams, root, ownership, assessments, signal)
        return openAction(seams, root, ownership, signal)
      })
      return { ...outcome, action }
    },
  }
}
