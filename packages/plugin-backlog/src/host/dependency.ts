import { createHash, randomUUID } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { readInventory as validateInventory } from '@dsh-studio/plugin-dependencies'
import { parse as parseYaml } from 'yaml'
import { samePath } from './checkout.js'
import { type CommandRunner, commandInvocation } from './command.js'
import type { BacklogConfig } from './config.js'
import { appTokenEnv, isAppLogin } from './github.js'
import { appPushUrl, pushEnvironment } from './implementation.js'

import {
  acquireLease,
  appendJournalEntry,
  compareAndSwapJsonFile,
  leaseFile,
  type Owner,
  readIdentity,
  readJournal,
  readLease,
  readTaskBinding,
  reconcileExpiration,
  releaseLease,
  withCheckoutLock,
  withStateLock,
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
 * The inventory is read from the checkout's committed `dependencies.yml`; the
 * generated module is never a fallback. The shared check is injected as a seam.
 *
 * One batch belongs to one run: `check`, `prepare`, and `open` share the
 * dependency lease, and a report is only replaced after the work it already
 * applied and deferred has been reconciled against the working tree.
 */

/** The registry job this tool runs. */
const JOB = 'dependency-update'

/** Repository path of the inventory's owning document. */
const INVENTORY_DOCUMENT = 'packages/plugin-dependencies/dependencies.yml'

/** The run report inside the automation checkout. */
const REPORT = join('.dsh', 'backlog', 'dependency', 'report.json')

/** Head prefix of the aggregated dependency pull request. */
const BRANCH_PREFIX = 'automation/dependencies/'

const COMMIT = /^[0-9a-f]{40}$/u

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
  readonly candidate?: string | null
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
  readonly range?: string | null
  readonly runtime?: string
  readonly covers?: Readonly<Record<string, string>>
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
  readonly readConfig: (root: string) => BacklogConfig
  readonly token: (root: string, signal?: AbortSignal) => Promise<string>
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
  /** Digests of files a script rewrote, so a later rollback invalidates the run. */
  readonly files?: readonly { readonly path: string; readonly sha256: string }[]
}

/** One prepared document replacement, recorded so a re-check can verify the tree. */
interface AppliedPin {
  readonly path: string
  /** The replacement literal the prepared document carries. */
  readonly text: string
  /** The inventory row block the literal belongs to, when the pin is row-scoped. */
  readonly row?: string
}

/** One prepared procedure whose working tree no longer carries its literals. */
interface MismatchRecord {
  readonly row: string
  readonly target: string
  readonly reason: string
  readonly procedure: ProcedureRecord
  readonly assessment?: AssessmentRecord
  readonly checkedRow?: CheckedRow
}

/** One recorded command of the publication gate. */
interface GateRecord {
  readonly command: string
  readonly exitCode: number
  readonly firstError?: string
}

/** One machine command the Host ran through its argv-only runner. */
interface MachineActionRecord {
  readonly row: string
  readonly command: string
  readonly args: readonly string[]
  readonly exitCode: number
  readonly firstError?: string
}

/** One action only the owner can take on the scheduler machine. */
interface OwnerActionRecord {
  readonly row: string
  readonly action: string
  readonly reason: string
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
  readonly machineActions?: readonly MachineActionRecord[]
  readonly ownerActions?: readonly OwnerActionRecord[]
  readonly mismatches?: readonly MismatchRecord[]
  /** The inventory range of every range row when the check read it. */
  readonly ranges?: Readonly<Record<string, string>>
  readonly pullRequest: number | null
  /** The published branch head the assessments and preparation belong to. */
  readonly head?: string
  readonly completedAt?: string
}

/** The command steps a repository procedure needs, in dependency order. */
type Step = 'install' | 'gen' | 'build' | 'gen2' | 'gen:check' | 'validate:repo'

/** The ordered steps; a run executes each needed step once. */
const STEPS: readonly Step[] = ['install', 'gen', 'build', 'gen2', 'gen:check', 'validate:repo']

/** The pnpm invocation of each step. */
const STEP_ARGUMENTS: Readonly<Record<Step, readonly string[]>> = {
  install: ['install'],
  gen: ['gen'],
  build: ['build'],
  gen2: ['gen'],
  'gen:check': ['gen:check'],
  'validate:repo': ['validate:repo'],
}

/** The full repository update cycle shared by repository-effect procedures. */
const REPO_STEPS: readonly Step[] = STEPS

/** One owning-document replacement of the row's current pin. */
interface DocumentPin {
  readonly path: string
  /** Literal text before the value; the old and new value share it. */
  readonly before: string
  /** Literal text after the value. */
  readonly after: string
  /** Alternate terminator for an open floor range with no upper-bound clause. */
  readonly openAfter?: string
  /** Replace every occurrence of the pin in the document. */
  readonly all?: boolean
  /** A missing optional document is skipped (older fixtures or installs). */
  readonly optional?: boolean
  /** Replace the version inside a range literal rather than an exact whole value. */
  readonly rangeFloor?: boolean
  /** The repository pin the document carries, when it differs from the running value. */
  readonly old?: string
}

/** One row-scoped inventory replacement. */
interface InventoryPin {
  /** The inventory row block that holds the value. */
  readonly row?: string
  readonly before: string
  readonly after: string
  /** Alternate terminator for an open floor range with no upper-bound clause. */
  readonly openAfter?: string
  /** The row whose checked value is replaced; defaults to the procedure row. */
  readonly from?: string
  /** Replace the floor version inside a range literal rather than an exact whole value. */
  readonly rangeFloor?: boolean
  /** The repository value the row carries, when it differs from the checked current value. */
  readonly old?: string
}

/** One script or machine command a procedure runs through the argv runner. */
interface ProcedureCommand {
  readonly kind: 'script' | 'machine'
  readonly program: string
  readonly args: (pair: { readonly current: string; readonly target: string }) => readonly string[]
  readonly label: (pair: { readonly current: string; readonly target: string }) => string
}

/** One owner action a procedure reports, never executing it. */
interface ProcedureOwnerAction {
  readonly action: (pair: { readonly current: string; readonly target: string }) => string
  readonly reason: string
}

/** One Host-owned update procedure. */
interface Procedure {
  readonly row: string
  readonly documents?: readonly DocumentPin[]
  readonly inventory?: readonly InventoryPin[]
  readonly steps: readonly Step[]
  readonly commands?: readonly ProcedureCommand[]
  /** The package.json script key that must exist before a script procedure runs. */
  readonly script?: string
  readonly ownerActions?: readonly ProcedureOwnerAction[]
  readonly verify?: ProcedureCommand
  /** Literals a row script must write; verified and recorded after the script runs. */
  readonly expected?: (pair: {
    readonly current: string
    readonly target: string
  }) => readonly AppliedPin[]
  /** Files a row script rewrites; their digests are recorded and verified later. */
  readonly trackedFiles?: readonly string[]
  /** Additional owning documents discovered in the fetched checkout for this row. */
  readonly dynamicDocuments?: (
    root: string,
    pair: { readonly current: string; readonly target: string },
  ) => Promise<readonly DocumentPin[]>
  /** Additional inventory pins discovered in the fetched checkout for this row. */
  readonly dynamicInventory?: (
    root: string,
    pair: { readonly current: string; readonly target: string },
  ) => Promise<readonly InventoryPin[]>
}

/** A GitHub issue-closing reference: a keyword followed by an issue number or URL. */
const ISSUE_CLOSING_REF =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?:\s*:\s*|\s+)(?:#\d+|[\w.-]+\/[\w.-]+#\d+|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+)\b/iu

/** Private data that must never be published in a dependency pull request body. */
const PRIVATE_BODY_DATA: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  {
    label: 'an absolute local path',
    pattern: /(?:^|[\s(`'"[])(?:[A-Za-z]:[\\/]|\\\\[A-Za-z0-9._-]+\\)/u,
  },
  {
    label: 'an absolute local path',
    pattern: /(?:^|[\s(`'"[])(?:\/(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+|~(?:[\\/]|$))/u,
  },
  {
    label: 'a credential token',
    pattern:
      /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})\b/u,
  },
  {
    label: 'private session data',
    pattern: /(?:<!--\s*dsh-studio:|\b(?:sessionId|session_id)\s*[:=]\s*[A-Za-z0-9_.-]{6,})/u,
  },
]

function privateBodyData(text: string): string | undefined {
  return PRIVATE_BODY_DATA.find((entry) => entry.pattern.test(text))?.label
}

/**
 * Rows deferred with a retirement even when they are not selected themselves.
 * The DSH engine target can supply desktop Computer Use, whose migration removes
 * the Nuphus MCP plugin.
 */
const DEPENDENTS: ReadonlyMap<string, readonly string[]> = new Map([['dsh-engine', ['nuphus-mcp']]])

/** Inventory rows that must be checked, assessed, and updated together. */
const LINKED_ROWS: ReadonlyMap<string, readonly string[]> = new Map([
  ['openspec-assets', ['openspec-assets', 'openspec-cli']],
  ['openspec-cli', ['openspec-assets', 'openspec-cli']],
])

/** The Codex fork files the rebase script three-way merges. */
const CODEX_FORK_TRACKED = [
  'packages/plugin-codex-subagent/lib/index.js',
  'packages/plugin-codex-subagent/lib/types/index.d.ts',
  'packages/plugin-codex-subagent/lib/types/run.d.ts',
  'packages/plugin-codex-subagent/lib/types/wire.d.ts',
]

/** A JSON dependency pin in a package manifest. */
function jsonPin(path: string, name: string, prefix = ''): DocumentPin {
  return { path, before: `"${name}": "${prefix}`, after: '"' }
}

function jsonPinAll(path: string, name: string, prefix = ''): DocumentPin {
  return { path, before: `"${name}": "${prefix}`, after: '"', all: true }
}

function docPin(
  path: string,
  before: string,
  after: string,
  options: {
    readonly all?: boolean
    readonly optional?: boolean
    readonly rangeFloor?: boolean
    readonly openAfter?: string
  } = {},
): DocumentPin {
  return {
    path,
    before,
    after,
    ...(options.all === true ? { all: true } : {}),
    ...(options.optional === true ? { optional: true } : {}),
    ...(options.rangeFloor === true ? { rangeFloor: true } : {}),
    ...(options.openAfter === undefined ? {} : { openAfter: options.openAfter }),
  }
}

/** One owning package manifest scanned for DSH engine and dependency pins. */
async function dshEngineDocuments(
  root: string,
  pair: { readonly current: string; readonly target: string },
): Promise<readonly DocumentPin[]> {
  const paths = ['package.json']
  try {
    for (const entry of await readdir(join(root, 'packages'), { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith('plugin-')) {
        paths.push(`packages/${entry.name}/package.json`)
      }
    }
  } catch {
    // A checkout without a packages directory still updates its root manifest.
  }
  // The repository pins follow the declared range floor, not the running app version.
  let repoPin = pair.current
  try {
    const dsh: unknown = JSON.parse(await readFile(join(root, DSH_JSON), 'utf8'))
    if (isRecord(dsh) && typeof dsh.enginesDsh === 'string') {
      repoPin = rangeFloorValue(dsh.enginesDsh) ?? repoPin
    }
  } catch {
    // A checkout without dsh.json keeps the checked current value as the pin.
  }
  const pins: DocumentPin[] = []
  for (const path of paths) {
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(join(root, path), 'utf8'))
    } catch {
      continue
    }
    if (!isRecord(parsed)) continue
    if (isRecord(parsed.engines) && typeof parsed.engines.dsh === 'string') {
      pins.push(docPin(path, '"dsh": ">=', ' <', { rangeFloor: true, openAfter: '"' }))
    }
    const names = new Set<string>()
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies'] as const) {
      const dependencies = parsed[section]
      if (!isRecord(dependencies)) continue
      for (const [name, value] of Object.entries(dependencies)) {
        if (!name.startsWith('@deepseek-ai/dsh-')) continue
        if (value !== repoPin && value !== pair.target) continue
        names.add(name)
      }
    }
    for (const name of names) {
      pins.push({ ...jsonPinAll(path, name), old: repoPin })
    }
  }
  return pins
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

const OPENSPEC_LOCK = 'packages/plugin-openspec/openspec.lock.json'
const PONYTAIL_LOCK = 'packages/plugin-ponytail/ponytail.lock.json'
const DOCS_INSTALL = 'docs/install.md'
const INSTALL_PS1 = 'install.ps1'
const DSH_JSON = 'dsh.json'
const CODEX_README = 'packages/plugin-codex-subagent/README.md'
const DOCS_CODEX = 'docs/codex-subagent.md'

const OPENSPEC_SCRIPT: ProcedureCommand = {
  kind: 'script',
  program: 'pnpm',
  args: ({ target }: { readonly current: string; readonly target: string }) => [
    'openspec:update',
    '--version',
    target,
  ],
  label: ({ target }: { readonly current: string; readonly target: string }) =>
    `pnpm openspec:update --version ${target}`,
}

const PONYTAIL_SCRIPT: ProcedureCommand = {
  kind: 'script',
  program: 'pnpm',
  args: ({ target }: { readonly current: string; readonly target: string }) => [
    'ponytail:update',
    '--version',
    target,
  ],
  label: ({ target }: { readonly current: string; readonly target: string }) =>
    `pnpm ponytail:update --version ${target}`,
}

const CODEX_FORK_SCRIPT: ProcedureCommand = {
  kind: 'script',
  program: 'pnpm',
  args: ({ current, target }: { readonly current: string; readonly target: string }) => [
    'codex-fork:rebase',
    '--target',
    target,
    '--current',
    current,
  ],
  label: ({ current, target }: { readonly current: string; readonly target: string }) =>
    `pnpm codex-fork:rebase --target ${target} --current ${current}`,
}

function vitestVerify(...paths: readonly string[]): ProcedureCommand {
  return {
    kind: 'script',
    program: 'pnpm',
    args: () => ['exec', 'vitest', 'run', ...paths, '--passWithNoTests=false'],
    label: () => `pnpm exec vitest run ${paths.join(' ')} --passWithNoTests=false`,
  }
}

function commandVerify(
  program: string,
  args: readonly string[],
  label = `${program} ${args.join(' ')}`,
): ProcedureCommand {
  return { kind: 'machine', program, args: () => args, label: () => label }
}

/** One individual verification per inventory row, run after the global gate. */
const VERIFIES: Readonly<Record<string, ProcedureCommand>> = {
  'openspec-assets': vitestVerify('packages/plugin-openspec/test/skill-provider.test.ts'),
  'openspec-cli': vitestVerify('packages/plugin-openspec/test/skill-provider.test.ts'),
  'ponytail-assets': vitestVerify('packages/plugin-ponytail/test'),
  'answer-me-with-html': vitestVerify('packages/plugin-answer-page/test'),
  'huashu-design': vitestVerify('packages/plugin-huashu-design/test'),
  'hindsight-package': vitestVerify('packages/plugin-hindsight/test/host.test.ts'),
  'hindsight-embed': commandVerify('hindsight-embed', ['--version']),
  fflate: vitestVerify('packages/plugin-hindsight/test/export-zip.test.ts'),
  'mcp-client': vitestVerify('packages/plugin-mcp-lazy/test/lazy-mcp.test.ts'),
  yaml: vitestVerify('packages/plugin-workflows/test'),
  schemastery: vitestVerify('packages/plugin-codex-subagent/test'),
  'openai-codex': vitestVerify('packages/plugin-codex-subagent/test'),
  'serena-agent': vitestVerify('packages/plugin-dependencies/test/host/check-inventory.test.ts'),
  'dsh-engine': commandVerify('pnpm', ['validate:repo']),
  node: commandVerify('node', ['--version']),
  pnpm: commandVerify('pnpm', ['--version']),
  uv: commandVerify('uv', ['--version']),
  'nuphus-mcp': commandVerify('npm', ['list', '-g', '@nuphus/nuphus-mcp']),
  playwright: commandVerify('python', ['-m', 'playwright', '--version']),
  rtk: commandVerify('rtk', ['--version']),
  python: commandVerify('python', ['--version']),
  ffmpeg: commandVerify('ffmpeg', ['-version']),
}

const OPENSPEC_DOCS_PINS: readonly DocumentPin[] = [
  {
    path: DOCS_INSTALL,
    before: 'npm install -g @fission-ai/openspec@',
    after: '\n',
    all: true,
    optional: true,
  },
]

function openspecInventoryPins(from: string): readonly InventoryPin[] {
  return [
    { row: 'openspec-assets', before: 'pinned: ', after: '\n', from },
    { row: 'openspec-cli', before: 'pinned: ', after: '\n', from },
    { before: 'command: "npm install -g @fission-ai/openspec@', after: '"', from },
  ]
}

const SERENA_DOC_PINS: readonly DocumentPin[] = [
  docPin('docs/setup-composition.md', '- serena-agent==', '\n', { optional: true }),
  docPin('docs/lazy-mcp.md', '"serena-agent==', '"', { all: true, optional: true }),
  docPin('docs/lazy-mcp.md', '`serena-agent==', '`', { optional: true }),
]

const CODEX_DOC_PINS: readonly DocumentPin[] = [
  docPin('README.md', 'ships `@openai/codex` ', ';', { optional: true }),
  docPin('README.md', 'runs `@openai/codex` ', ' and', { optional: true }),
  docPin(CODEX_README, '(`@openai/codex` `', '`)', { optional: true }),
  docPin(CODEX_README, 'verified against the bundled `@openai/codex` ', ',', {
    optional: true,
  }),
  docPin(CODEX_README, '- Bundled CLI: `@openai/codex` `', '`', { optional: true }),
  docPin(DOCS_CODEX, 'dependency `@openai/codex` `', '`', { optional: true }),
  docPin(DOCS_CODEX, 'verified against the bundled `@openai/codex` ', ',', { optional: true }),
  docPin(DOCS_CODEX, 'bundled `@openai/codex`\n', ' dependency', { optional: true }),
]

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

/** One inventory range-floor replacement inside a row block. */
function inventoryRangePin(
  row: string,
  before: string,
  after: string,
  openAfter?: string,
): InventoryPin {
  return {
    row,
    before,
    after,
    rangeFloor: true,
    ...(openAfter === undefined ? {} : { openAfter }),
  }
}

/** The one exact procedure per inventory row; unsupported rows refuse atomically. */
const PROCEDURES: ReadonlyMap<string, Procedure> = new Map(
  [
    {
      row: 'openspec-assets',
      documents: [{ path: OPENSPEC_LOCK, before: '"version": "', after: '"' }],
      inventory: openspecInventoryPins('openspec-assets'),
      steps: REPO_STEPS,
      commands: [OPENSPEC_SCRIPT],
      script: 'openspec:update',
    },
    {
      row: 'openspec-cli',
      documents: OPENSPEC_DOCS_PINS,
      inventory: openspecInventoryPins('openspec-cli'),
      steps: REPO_STEPS,
      commands: [
        {
          kind: 'machine',
          program: 'npm',
          args: ({ target }: { readonly current: string; readonly target: string }) => [
            'install',
            '-g',
            `@fission-ai/openspec@${target}`,
          ],
          label: ({ target }: { readonly current: string; readonly target: string }) =>
            `npm install -g @fission-ai/openspec@${target}`,
        },
        OPENSPEC_SCRIPT,
      ],
      script: 'openspec:update',
    },
    {
      row: 'ponytail-assets',
      documents: [{ path: PONYTAIL_LOCK, before: '"version": "', after: '"' }],
      inventory: [inventoryPin('ponytail-assets', 'pinned: ')],
      steps: REPO_STEPS,
      commands: [PONYTAIL_SCRIPT],
      script: 'ponytail:update',
    },
    {
      row: 'answer-me-with-html',
      documents: [
        docPin(DSH_JSON, 'github:QingYunA/answer-me-with-html#', '"'),
        docPin(INSTALL_PS1, 'github:QingYunA/answer-me-with-html#', "'"),
      ],
      inventory: [inventoryPin('answer-me-with-html', 'pinned: ')],
      steps: REPO_STEPS,
    },
    {
      row: 'huashu-design',
      documents: [
        docPin(DSH_JSON, 'github:alchaincyf/huashu-design#', '"'),
        docPin(INSTALL_PS1, 'github:alchaincyf/huashu-design#', "'"),
      ],
      inventory: [inventoryPin('huashu-design', 'pinned: ')],
      steps: REPO_STEPS,
    },
    {
      row: 'hindsight-package',
      documents: [
        jsonPin('packages/plugin-hindsight/package.json', '@vectorize-io/hindsight-coding-agents'),
        { ...jsonPin('package.json', '@vectorize-io/hindsight-coding-agents'), optional: true },
      ],
      inventory: [inventoryPin('hindsight-package', 'pinned: ')],
      steps: REPO_STEPS,
    },
    {
      row: 'hindsight-embed',
      documents: [
        docPin(INSTALL_PS1, "$ToolVersion = '", "'"),
        docPin(INSTALL_PS1, "$ApiVersion = '", "'"),
      ],
      inventory: [inventoryPin('hindsight-embed', 'pinned: ')],
      steps: REPO_STEPS,
      ownerActions: [
        {
          action: () => 'install.ps1 -HindsightOnly',
          reason:
            'Run the installer from an ordinary PowerShell window; the session never runs the installer.',
        },
      ],
    },
    {
      row: 'fflate',
      documents: [jsonPin('packages/plugin-hindsight/package.json', 'fflate')],
      inventory: [inventoryPin('fflate', 'pinned: ')],
      steps: REPO_STEPS,
    },
    {
      row: 'mcp-client',
      documents: [jsonPin('packages/plugin-mcp-lazy/package.json', '@modelcontextprotocol/client')],
      inventory: [inventoryPin('mcp-client', 'pinned: ')],
      steps: REPO_STEPS,
    },
    {
      row: 'yaml',
      documents: [
        jsonPin('packages/plugin-workflows/package.json', 'yaml'),
        jsonPin('packages/plugin-backlog/package.json', 'yaml'),
        { ...jsonPin('package.json', 'yaml'), optional: true },
      ],
      inventory: [inventoryPin('yaml', 'pinned: ')],
      steps: REPO_STEPS,
    },
    {
      row: 'schemastery',
      documents: [
        jsonPinAll('packages/plugin-codex-subagent/package.json', '@deepseek-ai/schemastery', '~'),
        jsonPinAll('packages/plugin-workflows/package.json', '@deepseek-ai/schemastery', '~'),
        jsonPinAll('packages/plugin-worktrees/package.json', '@deepseek-ai/schemastery', '~'),
        jsonPinAll('packages/plugin-goal-continuity/package.json', '@deepseek-ai/schemastery', '~'),
        jsonPinAll('packages/plugin-goal-controller/package.json', '@deepseek-ai/schemastery', '~'),
        jsonPinAll('packages/plugin-coordinator/package.json', '@deepseek-ai/schemastery', '~'),
      ],
      inventory: [
        inventoryPin('schemastery', 'pinned: '),
        inventoryPin('schemastery', 'range: "~', '"'),
      ],
      steps: REPO_STEPS,
    },
    {
      row: 'openai-codex',
      documents: [
        jsonPin('packages/plugin-codex-subagent/package.json', '@openai/codex'),
        NOTICE_CODEX_PIN,
        { ...jsonPin('package.json', '@openai/codex'), optional: true },
        ...CODEX_DOC_PINS,
      ],
      inventory: [
        inventoryPin('openai-codex', 'pinned: '),
        inventoryPin('codex-fork', 'version: ', '\n', 'openai-codex'),
      ],
      steps: REPO_STEPS,
    },
    {
      row: 'codex-fork',
      inventory: [],
      steps: REPO_STEPS,
      commands: [CODEX_FORK_SCRIPT],
      script: 'codex-fork:rebase',
      expected: ({ target }: { readonly current: string; readonly target: string }) => [
        { path: 'packages/plugin-codex-subagent/NOTICE', text: `version\n\`${target}\`` },
        { path: INVENTORY_DOCUMENT, text: `pinned: ${target}`, row: 'codex-fork' },
      ],
      trackedFiles: CODEX_FORK_TRACKED,
      verify: {
        kind: 'machine',
        program: 'pnpm',
        args: () => ['exec', 'vitest', 'run', 'packages/plugin-codex-subagent/test'],
        label: () => 'pnpm exec vitest run packages/plugin-codex-subagent/test',
      },
    },
    {
      row: 'serena-agent',
      documents: [DEFAULTS_SERENA_PIN, ...SERENA_DOC_PINS],
      inventory: [inventoryPin('serena-agent', 'pinned: ')],
      steps: REPO_STEPS,
    },
    {
      row: 'dsh-engine',
      documents: [
        docPin(DSH_JSON, '"runtime": "', '"', { optional: true, rangeFloor: true }),
        docPin(DSH_JSON, '"enginesDsh": ">=', ' <', {
          optional: true,
          rangeFloor: true,
          openAfter: '"',
        }),
        docPin(INSTALL_PS1, "$DshEngineRange = '>=", ' <', {
          optional: true,
          rangeFloor: true,
          openAfter: "'",
        }),
      ],
      inventory: [inventoryRangePin('dsh-engine', 'range: ">=', ' <', '"')],
      steps: REPO_STEPS,
      dynamicDocuments: dshEngineDocuments,
      dynamicInventory: async (root: string) => {
        let repoPin = '0'
        try {
          const dsh: unknown = JSON.parse(await readFile(join(root, DSH_JSON), 'utf8'))
          if (isRecord(dsh) && typeof dsh.enginesDsh === 'string') {
            repoPin = rangeFloorValue(dsh.enginesDsh) ?? repoPin
          }
        } catch {
          // The covers pins still follow the checked repository floor when readable.
        }
        const inventory = await readInventory(root)
        const row = inventory.rows.find((entry) => entry.id === 'dsh-engine')
        return Object.keys(row?.covers ?? {}).map((name) => ({
          row: 'dsh-engine',
          before: `      "${name}": `,
          after: '\n',
          old: repoPin,
        }))
      },
      ownerActions: [
        {
          action: () =>
            'Install a DeepSeek Harness runtime inside the declared range and restart the application',
          reason: 'The running application owns its runtime; the job never replaces it.',
        },
      ],
    },
    {
      row: 'node',
      documents: [
        docPin('package.json', '"node": ">=', ' <', { optional: true, rangeFloor: true }),
      ],
      inventory: [inventoryRangePin('node', 'range: ">=', ' <')],
      steps: REPO_STEPS,
      ownerActions: [
        {
          action: () =>
            'Install a Node.js runtime inside the declared range and restart the application',
          reason: 'The running application owns its runtime; the job never swaps it.',
        },
      ],
    },
    {
      row: 'pnpm',
      documents: [PACKAGE_MANAGER_PIN],
      inventory: [inventoryPin('pnpm', 'pinned: ')],
      steps: REPO_STEPS,
      commands: [
        {
          kind: 'machine',
          program: 'npm',
          args: ({ target }: { readonly current: string; readonly target: string }) => [
            'install',
            '--global',
            `pnpm@${target}`,
          ],
          label: ({ target }: { readonly current: string; readonly target: string }) =>
            `npm install --global pnpm@${target}`,
        },
      ],
    },
    {
      row: 'uv',
      inventory: [],
      steps: [],
      ownerActions: [
        {
          action: () =>
            'Install or update uv from the project installation guide, then rerun install.ps1 to provision the Hindsight runtime',
          reason:
            'The inventory documents only the uv installation guide; no confirmed version target or exact idempotent command is declared.',
        },
      ],
    },
    {
      row: 'nuphus-mcp',
      inventory: [],
      steps: [],
      commands: [
        {
          kind: 'machine',
          program: 'npm',
          args: () => ['install', '-g', '@nuphus/nuphus-mcp@latest'],
          label: () => 'npm install -g @nuphus/nuphus-mcp@latest',
        },
      ],
    },
    {
      row: 'playwright',
      inventory: [],
      steps: [],
      ownerActions: [
        {
          action: () =>
            'Install or update Playwright from the project installation guide with a confirmed exact version, then run python -m playwright install chromium and verify a screenshot and a PPTX export',
          reason:
            'The inventory documents only an unpinned Playwright install; no confirmed version target or exact versioned command is declared.',
        },
      ],
    },
    {
      row: 'rtk',
      inventory: [],
      steps: [],
      ownerActions: [
        {
          action: () =>
            'Install rtk from the project installation guide (winget or Homebrew), then run rtk --version and rtk gain',
          reason:
            'The inventory documents only the installation guide; the Host never guesses a package manager.',
        },
      ],
    },
    {
      row: 'python',
      inventory: [],
      steps: [],
      ownerActions: [
        {
          action: () =>
            'Install Python 3 from https://www.python.org/downloads/ and run python -m playwright install chromium',
          reason:
            'The inventory documents only the download page; no exact idempotent command exists.',
        },
      ],
    },
    {
      row: 'ffmpeg',
      inventory: [],
      steps: [],
      ownerActions: [
        {
          action: () => 'Install ffmpeg and put it on PATH, then verify a video export with audio',
          reason:
            'The inventory documents only the presence requirement; the Host never guesses an installer.',
        },
      ],
    },
  ].map((procedure) => {
    const existing = (procedure as { readonly verify?: ProcedureCommand }).verify
    const verify = existing ?? VERIFIES[procedure.row]
    return [
      procedure.row,
      { ...procedure, ...(verify === undefined ? {} : { verify }) } as Procedure,
    ]
  }),
)

/** Every inventory row id that has one Host-owned procedure. */
export function dependencyProcedureRows(): readonly string[] {
  return [...PROCEDURES.keys()].sort()
}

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
  return (
    text
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find((line) => line !== '') ?? ''
  )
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
  seams: { readonly now: () => number },
  ownership: BatchOwnership,
): Promise<boolean> {
  const lease = await readLease(root, ownership.job, seams.now)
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

/** Write one owned report through compare-and-set on the stored report. */
async function ownedReportWrite(
  root: string,
  seams: { readonly now: () => number },
  ownership: BatchOwnership,
  action: string,
  expected: DependencyReport | undefined,
  report: DependencyReport,
): Promise<RunOutcome | undefined> {
  // Hold the lease's own state lock around the ownership check and the report
  // CAS: an expired attempt can never write after a takeover acquired the lease.
  return withStateLock(leaseFile(root, ownership.job), async () => {
    let current: DependencyReport | undefined | null = expected
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (!(await stillOwns(root, seams, ownership))) return leaseLost(action)
      const swapped = await compareAndSwapJsonFile(dependencyReportFile(root), current, report)
      if (swapped) return undefined
      // A live owner retries against the current report on conflict; it never
      // blind-writes over the document that changed underneath it.
      if (!(await stillOwns(root, seams, ownership))) return leaseLost(action)
      const reread = await readReport(root)
      current = reread === undefined ? undefined : reread
    }
    return leaseLost(action)
  })
}

/** Read the inventory from the target checkout's `dependencies.yml`. */
async function readInventory(root: string): Promise<{
  readonly document: unknown
  readonly rows: readonly InventoryRowDocument[]
}> {
  const path = join(root, INVENTORY_DOCUMENT)
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    throw new Error(
      `The checkout "${root}" has no readable ${INVENTORY_DOCUMENT}; restore the document there and retry the check`,
    )
  }
  let parsed: unknown
  try {
    parsed = parseYaml(text)
  } catch {
    throw new Error(
      `The checkout "${root}" carries an unreadable ${INVENTORY_DOCUMENT}; restore the document there and retry the check`,
    )
  }
  let document: ReturnType<typeof validateInventory>
  try {
    document = validateInventory(parsed)
  } catch (error) {
    throw new Error(
      `The checkout "${root}" carries an unreadable ${INVENTORY_DOCUMENT}: ${messageOf(error)}`,
    )
  }
  const rows = document.rows.map((row) => ({
    id: row.id,
    pinned: row.pinned,
    shape: row.shape,
    ...(row.range === undefined ? {} : { range: row.range }),
    ...(row.runtime === undefined ? {} : { runtime: row.runtime }),
    ...(row.covers === undefined ? {} : { covers: row.covers }),
    owner: { document: row.owner.document },
  }))
  return { document, rows }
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
    if (
      entry.candidate !== undefined &&
      entry.candidate !== null &&
      typeof entry.candidate !== 'string'
    ) {
      throw new Error(`The shared inventory check reported an unreadable candidate for row "${id}"`)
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
      ...(typeof entry.candidate === 'string' ? { candidate: entry.candidate } : {}),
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

/**
 * Turn the shared checker's range and presence states into the update pair the
 * dependency job can assess and apply, without changing the dashboard states.
 */
function automationRow(row: CheckedRow, inventory: InventoryRowDocument | undefined): CheckedRow {
  if (
    inventory?.shape === 'range' &&
    row.state === 'current' &&
    typeof row.candidate === 'string' &&
    row.current !== null
  ) {
    return {
      ...row,
      state: 'update',
      target: row.candidate,
      detail: `Update ${row.current} to ${row.candidate} inside the declared range.`,
    }
  }
  if (
    inventory?.shape === 'fork' &&
    row.state === 'update' &&
    row.current !== null &&
    row.target !== null
  ) {
    const currentMajor = /^(\d+)\./u.exec(row.current)?.[1]
    const targetMajor = /^(\d+)\./u.exec(row.target)?.[1]
    if (currentMajor !== undefined && targetMajor !== undefined && currentMajor !== targetMajor) {
      return {
        ...row,
        state: 'decision',
        target: null,
        detail: `Upstream ${row.target} changes the major version from ${row.current}; rebasing the fork is a decision.`,
      }
    }
  }
  if (inventory?.shape === 'presence' && (row.state === 'update' || row.target !== null)) {
    return {
      ...row,
      state: row.state === 'update' ? 'decision' : row.state,
      target: null,
      detail:
        'Presence rows carry no confirmed version target; the documented command stays an owner action.',
    }
  }
  return row
}

/** Whether a procedure only reports an owner action and executes nothing itself. */
function ownerOnlyProcedure(procedure: Procedure | undefined): boolean {
  return (
    procedure !== undefined &&
    (procedure.commands ?? []).length === 0 &&
    procedure.steps.length === 0 &&
    (procedure.documents ?? []).length === 0 &&
    (procedure.inventory ?? []).length === 0 &&
    procedure.dynamicDocuments === undefined &&
    procedure.dynamicInventory === undefined &&
    procedure.script === undefined &&
    (procedure.ownerActions ?? []).length > 0
  )
}

/** Split the checked rows into the admissible selection and the rest. */
function selectRows(rows: readonly CheckedRow[]): {
  readonly selected: readonly CheckedRow[]
  readonly skipped: readonly SkippedRow[]
} {
  const candidates = new Map(
    rows.filter((row) => row.state === 'update' && row.target !== null).map((row) => [row.id, row]),
  )
  const linkedRejected = new Set<string>()
  for (const [id, group] of LINKED_ROWS) {
    const row = candidates.get(id)
    if (row === undefined) continue
    const consistent = group.every((member) => {
      const candidate = candidates.get(member)
      return candidate !== undefined && candidate.target === row.target
    })
    if (!consistent) {
      for (const member of group) if (candidates.has(member)) linkedRejected.add(member)
    }
  }
  const selected: CheckedRow[] = []
  const skipped: SkippedRow[] = []
  for (const row of rows) {
    if (candidates.has(row.id) && !linkedRejected.has(row.id)) {
      selected.push(row)
    } else if (linkedRejected.has(row.id)) {
      skipped.push({
        id: row.id,
        state: row.state,
        reason: `Linked OpenSpec rows must update together to the same admissible target; "${row.id}" cannot be applied alone`,
      })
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
  if (pins.length === 0 && (procedure.files ?? []).length === 0) {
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
  for (const file of procedure.files ?? []) {
    let text: string
    try {
      text = await readFile(join(root, file.path), 'utf8')
    } catch {
      return false
    }
    if (createHash('sha256').update(text).digest('hex') !== file.sha256) return false
  }
  return true
}

/** Whether the documents now carry the fresh pin value instead of the prepared target. */
async function reconciledTo(
  root: string,
  procedure: ProcedureRecord,
  current: string,
): Promise<boolean> {
  if ((procedure.files ?? []).length > 0) return false
  const pins = procedure.pins ?? []
  if (pins.length === 0) return false
  for (const pin of pins) {
    let text: string
    try {
      text = await readFile(join(root, pin.path), 'utf8')
    } catch {
      return false
    }
    const scope = pin.row === undefined ? {} : { row: pin.row }
    if (carriesPin(text, { find: pin.text, ...scope })) return false
    const fresh = pin.text.replaceAll(procedure.target, current)
    if (!carriesPin(text, { find: fresh, ...scope })) return false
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
  readonly rows: readonly CheckedRow[]
  readonly procedures: readonly ProcedureRecord[]
  readonly assessments: readonly AssessmentRecord[]
  readonly deferred: readonly RetirementRecord[]
  readonly gates: readonly GateRecord[]
  readonly machineActions: readonly MachineActionRecord[]
  readonly ownerActions: readonly OwnerActionRecord[]
  readonly mismatches: readonly MismatchRecord[]
}

/** Whether a previous batch was already consumed by a completed publication. */
async function batchConsumed(root: string, report: DependencyReport): Promise<boolean> {
  const journal = await readJournal(root)
  return (journal?.entries ?? []).some(
    (entry) =>
      entry.kind === 'batch' &&
      entry.phase === 'consumed' &&
      entry.key === `${report.runId}/${report.sha}`,
  )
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
  publishedClosed: boolean,
): Promise<CarriedBatch> {
  const known = new Set(inventory.map((row) => row.id))
  const deferred = previous.deferred.filter((item) => known.has(item.row))
  // A consumed batch, or a confirmed publication whose pull request is gone,
  // starts fresh regardless of the fetched SHA; only pending migrations remain.
  if (publishedClosed || (await batchConsumed(root, previous))) {
    const deferredIds = deferredRowIds(deferred)
    const kept = previous.assessments.filter((record) => {
      if (!deferredIds.has(record.row)) return false
      const row = rows.find((entry) => entry.id === record.row)
      return row !== undefined && 'record' in readAssessment(row, record, sha)
    })
    return {
      rows,
      procedures: [],
      assessments: kept,
      deferred,
      gates: [],
      machineActions: [],
      ownerActions: [],
      mismatches: [],
    }
  }
  const procedures: ProcedureRecord[] = []
  const mismatches: MismatchRecord[] = []
  const restoredAssessments: AssessmentRecord[] = []
  const restoredRows = new Map<string, CheckedRow>()
  let reverted = false
  const dropped = new Set<string>()
  for (const record of previous.mismatches ?? []) {
    const fresh = rows.find((row) => row.id === record.row)
    if (fresh === undefined) continue
    if (await procedureIntact(root, record.procedure)) {
      if (previous.sha === sha) {
        procedures.push(record.procedure)
        if (record.assessment !== undefined) restoredAssessments.push(record.assessment)
        if (record.checkedRow !== undefined) restoredRows.set(record.row, record.checkedRow)
      }
      continue
    }
    // Clear a mismatch only once every document carries the fresh inventory value.
    if (
      fresh.current !== null &&
      fresh.current !== record.target &&
      (await reconciledTo(root, record.procedure, fresh.current))
    ) {
      continue
    }
    mismatches.push(record)
    if (record.checkedRow !== undefined) restoredRows.set(record.row, record.checkedRow)
  }
  for (const procedure of previous.procedures) {
    if (await procedureIntact(root, procedure)) procedures.push(procedure)
    else {
      reverted = true
      dropped.add(procedure.row)
      const assessment = previous.assessments.find((record) => record.row === procedure.row)
      const checkedRow = previous.rows.find(
        (entry) => entry.id === procedure.row && entry.target === procedure.target,
      )
      const reason = `The working tree no longer carries the prepared ${procedure.target} of row "${procedure.row}"; restore the prepared documents or reconcile them before the batch can complete`
      mismatches.push({
        row: procedure.row,
        target: procedure.target,
        reason,
        procedure,
        ...(assessment === undefined ? {} : { assessment }),
        ...(checkedRow === undefined ? {} : { checkedRow }),
      })
      if (checkedRow !== undefined) restoredRows.set(procedure.row, checkedRow)
    }
  }
  // An applied procedure keeps the original selection pair it was assessed
  // under: the re-check sees the already edited pin as current, but the
  // evidence and completion checks still belong to the prepared update.
  const carriedRows = new Map(procedures.map((procedure) => [procedure.row, procedure.target]))
  const mergedRows: CheckedRow[] = []
  const covered = new Set<string>()
  for (const row of rows) {
    const target = carriedRows.get(row.id)
    if (target !== undefined) {
      const original =
        restoredRows.get(row.id) ??
        previous.rows.find(
          (entry) => entry.id === row.id && entry.target === target && entry.current !== null,
        )
      if (original !== undefined) {
        mergedRows.push(original)
        covered.add(row.id)
        continue
      }
    }
    const restored = restoredRows.get(row.id)
    if (restored !== undefined) {
      mergedRows.push(restored)
      covered.add(row.id)
      continue
    }
    if (!carriedRows.has(row.id)) mergedRows.push(row)
  }
  for (const procedure of procedures) {
    if (covered.has(procedure.row)) continue
    const original =
      restoredRows.get(procedure.row) ??
      previous.rows.find((entry) => entry.id === procedure.row && entry.target === procedure.target)
    if (original !== undefined) mergedRows.push(original)
  }
  const byRow = new Map(mergedRows.map((row) => [row.id, row]))
  const carriedIds = new Set(procedures.map((procedure) => procedure.row))
  const keptAssessments = previous.assessments.filter((record) => {
    // A pin that moved after it was assessed invalidates the evidence even when
    // the fetched inventory still reports the old pair.
    if (dropped.has(record.row)) return false
    const row = byRow.get(record.row)
    if (carriedIds.has(record.row) && previous.sha !== sha) return false
    return row !== undefined && 'record' in readAssessment(row, record, sha)
  })
  const assessments = [
    ...new Map(
      [
        ...keptAssessments,
        ...restoredAssessments.filter((record) => {
          if (!restoredRows.has(record.row)) return false
          const row = byRow.get(record.row)
          return row !== undefined && 'record' in readAssessment(row, record, sha)
        }),
      ].map((record) => [record.row, record]),
    ).values(),
  ]
  const gates =
    reverted || mismatches.length > 0 || procedures.length === 0 || previous.sha !== sha
      ? []
      : previous.gates
  const keptRevision =
    !reverted && mismatches.length === 0 && procedures.length > 0 && previous.sha === sha
  return {
    rows: mergedRows,
    procedures,
    assessments,
    deferred,
    gates,
    machineActions: keptRevision ? (previous.machineActions ?? []) : [],
    ownerActions: keptRevision ? (previous.ownerActions ?? []) : [],
    mismatches,
  }
}

/** The `check` action: the shared check, the carried batch, and the selection. */
async function checkAction(
  seams: DependencySeams,
  root: string,
  ownership: BatchOwnership,
  targetSha: string,
  signal?: AbortSignal,
): Promise<RunOutcome> {
  const previous = await readReport(root)
  const inventory = await readInventory(root)
  const before = await readHead(seams.git, root, signal)
  if (before !== targetSha) {
    return {
      result: failure(
        'check',
        'stale',
        `The dependency checkout HEAD ${before} differs from fetched origin/main ${targetSha}; check out the fetched target or rerun the job, because the automation never resets local state`,
      ),
      finished: true,
    }
  }
  let publishedClosed = false
  // A confirmed publication keeps its saved report and merge proofs while its
  // pull request is open; a daily check must wait instead of replacing them.
  if (
    previous !== undefined &&
    ((previous.pullRequest !== null && previous.pullRequest !== undefined) ||
      previous.head !== undefined)
  ) {
    let token: string
    try {
      token = await seams.token(root, signal)
    } catch (error) {
      return {
        result: failure(
          'check',
          'github',
          `The GitHub App installation token could not be minted: ${messageOf(error)}`,
        ),
        finished: true,
      }
    }
    const existing = await findOpenPullRequest(seams, root, token, signal)
    if ('remedy' in existing) {
      return { result: failure('check', 'github', existing.remedy), finished: true }
    }
    if (existing.open) {
      if (previous.pullRequest === existing.number) {
        return {
          result: success('check', {
            sha: previous.sha,
            complete: true,
            selected: [],
            skipped: [],
            pullRequest: existing.number,
            preserved: true,
            waitForReview: true,
            nextAction:
              'Wait for the owner to merge or close the existing pull request; do not call prepare or open while it stays open',
            report: dependencyReportFile(root),
            note: `Dependency pull request #${String(existing.number)} on \`${existing.branch}\` is still open; the saved report and its proofs are preserved until it closes or merges`,
          }),
          finished: true,
        }
      }
      return {
        result: failure(
          'check',
          'pull-request',
          `Dependency pull request #${String(existing.number)} on \`${existing.branch}\` is already open; close or merge it before the next batch`,
        ),
        finished: true,
      }
    }
    publishedClosed = true
  }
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
  const sharedRows = checkedRows(checked, inventory.rows)
  const inventoryById = new Map(inventory.rows.map((row) => [row.id, row]))
  const rows = sharedRows.map((row) => automationRow(row, inventoryById.get(row.id)))
  const at = new Date(seams.now()).toISOString()
  const carried =
    previous === undefined
      ? {
          rows,
          procedures: [],
          assessments: [],
          deferred: [],
          gates: [],
          machineActions: [],
          ownerActions: [],
          mismatches: [],
        }
      : await carriedBatch(root, previous, rows, before, inventory.rows, publishedClosed)
  const allRows = carried.rows
  const { selected, skipped } = selectRows(allRows)
  const ranges = Object.fromEntries(
    inventory.rows.flatMap((row) =>
      typeof row.range === 'string' ? [[row.id, row.range] as const] : [],
    ),
  )
  const ownerActions: OwnerActionRecord[] = [...carried.ownerActions]
  const ownerActionKeys = new Set(
    ownerActions.map((item) => `${item.row}\u0000${item.action}\u0000${item.reason}`),
  )
  for (const row of allRows) {
    if (row.state !== 'not-installed' && row.state !== 'decision') continue
    const procedure = PROCEDURES.get(row.id)
    if (!ownerOnlyProcedure(procedure)) continue
    for (const ownerAction of procedure?.ownerActions ?? []) {
      const item: OwnerActionRecord = {
        row: row.id,
        action: ownerAction.action({ current: row.current ?? '', target: row.target ?? '' }),
        reason: ownerAction.reason,
      }
      const key = `${item.row}\u0000${item.action}\u0000${item.reason}`
      if (ownerActionKeys.has(key)) continue
      ownerActionKeys.add(key)
      ownerActions.push(item)
    }
  }
  const report: DependencyReport = {
    runId: ownership.runId,
    owner: { job: ownership.job, runId: ownership.runId },
    attempt: ownership.attempt,
    fetchedAt: at,
    date: at.slice(0, 10),
    sha: targetSha,
    checkedAt: typeof checked.checkedAt === 'string' ? checked.checkedAt : at,
    rows: allRows,
    selected: selected.map((row) => row.id),
    skipped,
    assessments: carried.assessments,
    deferred: carried.deferred,
    procedures: carried.procedures,
    gates: carried.gates,
    machineActions: carried.machineActions,
    ownerActions,
    ranges,
    ...(carried.mismatches.length === 0 ? {} : { mismatches: carried.mismatches }),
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
  const lost = await ownedReportWrite(root, seams, ownership, 'check', previous, report)
  if (lost !== undefined) return lost
  await journalBatch(root, report, 'confirmed')
  return {
    result: success('check', {
      sha: targetSha,
      complete: checked.complete === true,
      selected: selected.map((row) => ({
        id: row.id,
        current: row.current,
        target: row.target,
      })),
      skipped,
      ...(carried.mismatches.length === 0
        ? {}
        : {
            mismatches: carried.mismatches.map((item) => ({
              row: item.row,
              target: item.target,
              reason: item.reason,
            })),
          }),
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
    const specific = procedureAssessmentRemedy(id, read.record)
    if (specific !== undefined) return { remedy: specific }
    records.push(read.record)
  }
  return { records }
}

/**
 * A row whose owning document needs a human comparison before readiness
 * requires that comparison in its assessment; a behavior change stays in the
 * normal OpenSpec process through the retire decision.
 */
function procedureAssessmentRemedy(rowId: string, record: AssessmentRecord): string | undefined {
  if (rowId === 'huashu-design') {
    const compared = record.findings.some(
      (finding) =>
        /description/iu.test(finding.capability) && /huashu-design/iu.test(finding.local),
    )
    if (compared) return undefined
    return 'Row "huashu-design" assessment must compare the new upstream SKILL.md with the adapter DESCRIPTION in packages/plugin-huashu-design/src/host/index.ts and record a finding whose capability is "adapter description" and whose local names the huashu-design adapter; use retain with the comparison evidence when the description stays in sync, or retire to route changed triggers or scope through the normal OpenSpec process'
  }
  if (rowId === 'answer-me-with-html') {
    const compared = record.findings.some((finding) => {
      const capability = finding.capability.trim().toLowerCase().replace(/\s+/gu, ' ')
      const local = finding.local.trim().replaceAll('\\', '/').replace(/^\.\//u, '')
      return (
        capability === 'adapter policy' &&
        (local === '@dsh-studio/plugin-answer-page' ||
          local === 'packages/plugin-answer-page/src/host/index.ts')
      )
    })
    if (compared) return undefined
    return 'Row "answer-me-with-html" assessment must compare the new upstream SKILL.md with the DSH adapter policy in packages/plugin-answer-page/src/host/index.ts and record a finding whose capability is exactly "adapter policy" and whose local is "@dsh-studio/plugin-answer-page" or "packages/plugin-answer-page/src/host/index.ts"; use retain with the comparison evidence when the policy stays compatible, or retire to route changed triggers, render flow, or CLI flags through the normal OpenSpec process'
  }
  return undefined
}

/** Every row deferred by a retirement, including the dependent rows. */
function deferredRowIds(deferred: readonly RetirementRecord[]): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const item of deferred) {
    ids.add(item.row)
    for (const row of item.deferredRows) ids.add(row)
    for (const linked of LINKED_ROWS.get(item.row) ?? []) ids.add(linked)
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
  const dependents = [
    ...(DEPENDENTS.get(assessment.row) ?? []),
    ...(LINKED_ROWS.get(assessment.row) ?? []).filter((id) => id !== assessment.row),
  ].filter((id) => report.rows.some((row) => row.id === id))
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
  readonly all?: boolean
}

/** Replace one literal occurrence, optionally inside one inventory row block. */
function replaceOnce(text: string, edit: PlannedEdit, label: string): string {
  if (edit.find === '') throw new Error(`The ${label} edit is empty; check the procedure table`)
  if (edit.row !== undefined) {
    const marker = `  - id: ${edit.row}\n`
    let search = 0
    let chosen: { start: number; scope: string } | undefined
    for (;;) {
      const start = text.indexOf(marker, search)
      if (start === -1) break
      const next = text.indexOf('\n  - id: ', start + marker.length)
      const end = next === -1 ? text.length : next + 1
      const scope = text.slice(start, end)
      if (scope.includes(edit.find)) {
        if (chosen !== undefined)
          throw new Error(
            `${label} has more than one "${edit.row}" block carrying the pin; the pin is ambiguous`,
          )
        chosen = { start, scope }
      }
      search = end
    }
    if (chosen === undefined) {
      throw new Error(
        `${label} has no row block "${edit.row}" carrying ${JSON.stringify(edit.find)}`,
      )
    }
    if (edit.all === true) {
      return (
        text.slice(0, chosen.start) +
        chosen.scope.replaceAll(edit.find, edit.replace) +
        text.slice(chosen.start + chosen.scope.length)
      )
    }
    const first = chosen.scope.indexOf(edit.find)
    if (chosen.scope.indexOf(edit.find, first + edit.find.length) !== -1) {
      throw new Error(
        `${label} carries ${JSON.stringify(edit.find)} more than once; the pin cannot be identified. Re-run check on the fetched tree`,
      )
    }
    const at = chosen.start + first
    return text.slice(0, at) + edit.replace + text.slice(at + edit.find.length)
  }
  const first = text.indexOf(edit.find)
  if (first === -1) {
    throw new Error(
      `${label} no longer carries ${JSON.stringify(edit.find)}; the pin is not where its row says it is. Re-run check on the fetched tree`,
    )
  }
  if (edit.all === true) return text.replaceAll(edit.find, edit.replace)
  if (text.indexOf(edit.find, first + edit.find.length) !== -1) {
    throw new Error(
      `${label} carries ${JSON.stringify(edit.find)} more than once; the pin cannot be identified. Re-run check on the fetched tree`,
    )
  }
  return text.slice(0, first) + edit.replace + text.slice(first + edit.find.length)
}

/** Whether one literal is present, optionally inside one inventory row block. */
function carriesPin(text: string, pin: { readonly find: string; readonly row?: string }): boolean {
  if (pin.row === undefined) return text.includes(pin.find)
  const marker = `  - id: ${pin.row}\n`
  let search = 0
  for (;;) {
    const start = text.indexOf(marker, search)
    if (start === -1) return false
    const next = text.indexOf('\n  - id: ', start + marker.length)
    const end = next === -1 ? text.length : next + 1
    if (text.slice(start, end).includes(pin.find)) return true
    search = end
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/** The floor version an inventory range declares. */
function rangeFloorValue(range: string | undefined): string | undefined {
  if (range === undefined) return undefined
  return /^>=\s*([0-9][0-9A-Za-z.+-]*)/u.exec(range.trim())?.[1]
}

/** The floor version currently written between two literal fragments. */
function findRangeFloor(
  text: string,
  before: string,
  after: string,
  row?: string,
): string | undefined {
  const pattern = new RegExp(
    `${escapeRegExp(before)}([0-9][0-9A-Za-z.+-]*)${escapeRegExp(after)}`,
    'u',
  )
  if (row === undefined) return pattern.exec(text)?.[1]
  const marker = `  - id: ${row}\n`
  let search = 0
  for (;;) {
    const start = text.indexOf(marker, search)
    if (start === -1) return undefined
    const next = text.indexOf('\n  - id: ', start + marker.length)
    const end = next === -1 ? text.length : next + 1
    const found = pattern.exec(text.slice(start, end))
    if (found?.[1] !== undefined) return found[1]
    search = end
  }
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
      const documentPins = [
        ...(procedure.documents ?? []),
        ...(procedure.dynamicDocuments === undefined
          ? []
          : await procedure.dynamicDocuments(root, pair)),
      ]
      for (const pin of documentPins) {
        let text: string
        try {
          text = await readDocument(pin.path)
        } catch (error) {
          if (pin.optional === true) continue
          throw error
        }
        const closedReplacement = `${pin.before}${pair.target}${pin.after}`
        const openReplacement =
          pin.openAfter === undefined ? undefined : `${pin.before}${pair.target}${pin.openAfter}`
        const already = text.includes(closedReplacement)
          ? closedReplacement
          : openReplacement !== undefined && text.includes(openReplacement)
            ? openReplacement
            : undefined
        if (already !== undefined) {
          documents.add(pin.path)
          pins.push({ path: pin.path, text: already })
          continue
        }
        let find = `${pin.before}${pin.old ?? pair.current}${pin.after}`
        let replacement = closedReplacement
        if (pin.rangeFloor === true) {
          let old = findRangeFloor(text, pin.before, pin.after)
          let terminator = pin.after
          let openStyle = false
          if (old === undefined && pin.openAfter !== undefined) {
            old = findRangeFloor(text, pin.before, pin.openAfter)
            terminator = pin.openAfter
            openStyle = old !== undefined
          }
          const expected = rangeFloorValue(report.ranges?.[id])
          if (old === undefined) {
            throw new Error(
              `${pin.path} no longer carries ${JSON.stringify(pin.before)}; the pin is not where its row says it is. Re-run check on the fetched tree`,
            )
          }
          if (expected === undefined || old !== expected) {
            throw new Error(
              `${pin.path} declares the range floor ${old} instead of the checked ${expected ?? 'none'} of row "${id}"; the range moved since check, so run action "check" again before preparing`,
            )
          }
          find = `${pin.before}${old}${terminator}`
          if (openStyle) replacement = `${pin.before}${pair.target}${terminator}`
        }
        files.set(
          pin.path,
          replaceOnce(
            text,
            {
              find,
              replace: replacement,
              ...(pin.all === true ? { all: true } : {}),
            },
            pin.path,
          ),
        )
        documents.add(pin.path)
        pins.push({ path: pin.path, text: replacement })
      }
      const inventoryPins = [
        ...(procedure.inventory ?? []),
        ...(procedure.dynamicInventory === undefined
          ? []
          : await procedure.dynamicInventory(root, pair)),
      ]
      for (const pin of inventoryPins) {
        const from = pin.from ?? id
        const source = updatePair(report, from)
        if ('remedy' in source) throw new Error(source.remedy)
        const text = await readDocument(INVENTORY_DOCUMENT)
        const closedReplacement = `${pin.before}${source.target}${pin.after}`
        const openReplacement =
          pin.openAfter === undefined ? undefined : `${pin.before}${source.target}${pin.openAfter}`
        const already = carriesPin(text, {
          find: closedReplacement,
          ...(pin.row === undefined ? {} : { row: pin.row }),
        })
          ? closedReplacement
          : openReplacement !== undefined &&
              carriesPin(text, {
                find: openReplacement,
                ...(pin.row === undefined ? {} : { row: pin.row }),
              })
            ? openReplacement
            : undefined
        if (already !== undefined) {
          documents.add(INVENTORY_DOCUMENT)
          pins.push({ path: INVENTORY_DOCUMENT, text: already, row: pin.row })
          continue
        }
        let find = `${pin.before}${pin.old ?? source.current}${pin.after}`
        let replacement = closedReplacement
        if (pin.rangeFloor === true) {
          let old = findRangeFloor(text, pin.before, pin.after, pin.row)
          let terminator = pin.after
          let openStyle = false
          if (old === undefined && pin.openAfter !== undefined) {
            old = findRangeFloor(text, pin.before, pin.openAfter, pin.row)
            terminator = pin.openAfter
            openStyle = old !== undefined
          }
          const expected = rangeFloorValue(report.ranges?.[from])
          if (old === undefined) {
            throw new Error(
              `${INVENTORY_DOCUMENT} has no row block "${pin.row ?? id}" carrying ${JSON.stringify(pin.before)}; the pin is not where its row says it is. Re-run check on the fetched tree`,
            )
          }
          if (expected === undefined || old !== expected) {
            throw new Error(
              `${INVENTORY_DOCUMENT} declares the range floor ${old} instead of the checked ${expected ?? 'none'} of row "${from}"; the range moved since check, so run action "check" again before preparing`,
            )
          }
          find = `${pin.before}${old}${terminator}`
          if (openStyle) replacement = `${pin.before}${source.target}${terminator}`
        }
        files.set(
          INVENTORY_DOCUMENT,
          replaceOnce(
            text,
            {
              find,
              replace: replacement,
              ...(pin.row === undefined ? {} : { row: pin.row }),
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
        commands: [
          ...(procedure.commands ?? []).map((command) => command.label(pair)),
          ...procedure.steps.map((step) => `pnpm ${STEP_ARGUMENTS[step].join(' ')}`),
        ],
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

/** Run one procedure script or machine command through the argv-only runner. */
async function runProcedureCommand(input: {
  readonly run: CommandRunner
  readonly root: string
  readonly row: string
  readonly command: ProcedureCommand
  readonly pair: { readonly current: string; readonly target: string }
  readonly signal?: AbortSignal
}): Promise<MachineActionRecord & { readonly label: string }> {
  const args = input.command.args(input.pair)
  const invocation = commandInvocation(input.command.program, args)
  const result = await input.run.run(invocation.command, invocation.args, {
    cwd: input.root,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  const firstError =
    result.exitCode === 0 ? undefined : firstLine(result.stderr) || firstLine(result.stdout)
  return {
    row: input.row,
    command: input.command.label(input.pair),
    args,
    exitCode: result.exitCode,
    ...(firstError === undefined || firstError === '' ? {} : { firstError }),
    label: input.command.label(input.pair),
  }
}

/** Whether the checkout's root manifest declares one package script. */
async function hasPackageScript(root: string, script: string): Promise<boolean> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    if (!isRecord(parsed) || !isRecord(parsed.scripts)) return false
    return typeof parsed.scripts[script] === 'string'
  } catch {
    return false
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
  targetSha: string,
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
  if (targetSha !== report.sha) {
    return {
      result: failure(
        'prepare',
        'stale',
        `The fetched origin/main moved from ${report.sha} to ${targetSha}; run action "check" again so the report matches the fetched tree`,
      ),
      finished: true,
    }
  }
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
  const mismatch = report.mismatches?.[0]
  if (mismatch !== undefined) {
    return { result: failure('prepare', 'tree', mismatch.reason), finished: false }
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
      const existingIndex = deferred.findIndex((entry) => retirementKey(entry) === key)
      if (known.has(key) && existingIndex !== -1) {
        const prior = deferred[existingIndex]!
        const change = item.change ?? prior.change
        const pullRequest = item.pullRequest ?? prior.pullRequest
        deferred[existingIndex] = {
          ...prior,
          ...item,
          ...(change === undefined ? {} : { change }),
          ...(pullRequest === undefined ? {} : { pullRequest }),
          migration:
            change === undefined
              ? prior.migration
              : `Retire \`${item.plugin}\` through the existing OpenSpec change \`${change}\`; no second change is created.`,
          nextAction:
            change === undefined
              ? prior.nextAction
              : `Use the existing OpenSpec change \`${change}\`; the dependency batch does not create another one.`,
          status: 'pending',
          deferredRows: [...new Set([...prior.deferredRows, ...item.deferredRows])],
        }
        continue
      }
      if (known.has(key)) continue
      known.add(key)
      deferred.push(item)
    }
  }

  const routine = report.selected.filter((id) => !deferredRows.has(id))
  const automated = routine.filter((id) => !ownerOnlyProcedure(PROCEDURES.get(id)))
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
  const pending = automated.filter((id) => !appliedRows.has(id))
  const failedGates = report.gates.some((gate) => gate.exitCode !== 0)
  // A retry after a failed command re-runs the gate even though every edit is
  // already applied; a resumed run with green gates applies nothing.
  const runGate =
    automated.length > 0 && (pending.length > 0 || failedGates || report.gates.length === 0)

  const ownerActions: OwnerActionRecord[] = [...(report.ownerActions ?? [])]
  const knownOwnerActions = new Set(
    ownerActions.map((item) => `${item.row}\u0000${item.action}\u0000${item.reason}`),
  )
  const recordOwnerActions = (id: string): void => {
    const procedure = PROCEDURES.get(id)
    const pair = updatePair(report, id)
    if (procedure === undefined || 'remedy' in pair) return
    for (const ownerAction of procedure.ownerActions ?? []) {
      const item: OwnerActionRecord = {
        row: id,
        action: ownerAction.action(pair),
        reason: ownerAction.reason,
      }
      const key = `${item.row}\u0000${item.action}\u0000${item.reason}`
      if (knownOwnerActions.has(key)) continue
      knownOwnerActions.add(key)
      ownerActions.push(item)
    }
  }
  for (const id of routine) {
    if (ownerOnlyProcedure(PROCEDURES.get(id))) recordOwnerActions(id)
  }

  // With no routine row left there is no retry path: a carried failed gate or
  // an applied procedure without its gate result is never completed silently.
  if (automated.length === 0) {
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
    ownerActions,
  }
  // A new owner takes an expired batch over here only through a journaled
  // handoff; the previous owner's last report is recorded expired before the
  // report is rewritten under this attempt.
  if (!(await stillOwns(root, seams, ownership))) return leaseLost('prepare')
  if (reportOwner(report).runId !== ownership.runId) {
    await journalBatch(root, report, 'expired')
  }
  const assessedLost = await ownedReportWrite(root, seams, ownership, 'prepare', report, assessed)
  if (assessedLost !== undefined) return assessedLost
  if (!runGate) {
    const completedAt =
      report.completedAt ??
      (automated.length === 0 ? new Date(seams.now()).toISOString() : undefined)
    if (completedAt !== undefined) {
      const completed: DependencyReport = { ...assessed, completedAt }
      const completedLost = await ownedReportWrite(
        root,
        seams,
        ownership,
        'prepare',
        assessed,
        completed,
      )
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
          ready: automated.length > 0,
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
        ready: automated.length > 0,
        report: dependencyReportFile(root),
      }),
      finished: false,
    }
  }

  // A script or machine command can fail; it runs before any planned document
  // is written, and every completed command is persisted before the next one.
  const machineActions: MachineActionRecord[] = [...(report.machineActions ?? [])]
  const executedCommands = new Set<string>()
  for (const id of pending) {
    const procedure = PROCEDURES.get(id)
    if (procedure?.script !== undefined && !(await hasPackageScript(root, procedure.script))) {
      return {
        result: failure(
          'prepare',
          'command',
          `Row "${id}" requires the package.json script "${procedure.script}", but it is missing; restore the script and retry`,
        ),
        finished: false,
      }
    }
  }
  let storedReport: DependencyReport = assessed
  for (const id of pending) {
    const procedure = PROCEDURES.get(id)
    if (procedure === undefined) continue
    const pair = updatePair(report, id)
    if ('remedy' in pair) {
      return { result: failure('prepare', 'edit', pair.remedy), finished: false }
    }
    for (const command of procedure.commands ?? []) {
      const key = `${command.program}\u0000${command.args(pair).join('\u0000')}`
      if (executedCommands.has(key)) continue
      executedCommands.add(key)
      if (!(await stillOwns(root, seams, ownership))) return leaseLost('prepare')
      const result = await runProcedureCommand({
        run: seams.run,
        root,
        row: id,
        command,
        pair,
        ...(signal === undefined ? {} : { signal }),
      })
      const { label, ...record } = result
      machineActions.push(record)
      const nextReport: DependencyReport = { ...assessed, machineActions }
      const recordedLost = await ownedReportWrite(
        root,
        seams,
        ownership,
        'prepare',
        storedReport,
        nextReport,
      )
      if (recordedLost !== undefined) return recordedLost
      storedReport = nextReport
      if (result.exitCode !== 0) {
        return {
          result: failure(
            'prepare',
            'command',
            `\`${label}\` exited ${String(result.exitCode)}${result.firstError === undefined ? '' : `: ${result.firstError}`}; the row stopped and no pull request may open`,
          ),
          finished: false,
        }
      }
    }
  }
  const plan = await planEdits(root, report, pending)
  if ('remedy' in plan) {
    return { result: failure('prepare', 'edit', plan.remedy), finished: false }
  }
  if (!(await stillOwns(root, seams, ownership))) return leaseLost('prepare')
  await writeDocuments(root, plan.files)

  const plannedProcedures: ProcedureRecord[] = []
  for (const row of plan.rows) {
    const procedure = PROCEDURES.get(row.row)
    const pair = updatePair(report, row.row)
    if (procedure === undefined || 'remedy' in pair) continue
    const documents = new Set(row.documents)
    const pins = [...row.pins]
    if (procedure.expected !== undefined) {
      for (const pin of procedure.expected(pair)) {
        let text: string
        try {
          text = await readFile(join(root, pin.path), 'utf8')
        } catch {
          return {
            result: failure(
              'prepare',
              'tree',
              `The ${row.row} procedure did not leave a readable ${pin.path}; restore the prepared documents and retry`,
            ),
            finished: false,
          }
        }
        if (
          !carriesPin(text, {
            find: pin.text,
            ...(pin.row === undefined ? {} : { row: pin.row }),
          })
        ) {
          return {
            result: failure(
              'prepare',
              'tree',
              `The ${row.row} procedure did not write the expected "${pin.text}" in ${pin.path}; restore the prepared documents and retry`,
            ),
            finished: false,
          }
        }
        documents.add(pin.path)
        pins.push(pin)
      }
    }
    let files: { readonly path: string; readonly sha256: string }[] | undefined
    if (procedure.trackedFiles !== undefined) {
      files = []
      for (const path of procedure.trackedFiles) {
        let text: string
        try {
          text = await readFile(join(root, path), 'utf8')
        } catch {
          return {
            result: failure(
              'prepare',
              'tree',
              `The ${row.row} procedure left no readable ${path}; restore the prepared fork files and retry`,
            ),
            finished: false,
          }
        }
        files.push({ path, sha256: createHash('sha256').update(text).digest('hex') })
      }
    }
    plannedProcedures.push({
      row: row.row,
      target: row.target,
      documents: [...documents],
      commands: row.commands,
      pins,
      ...(files === undefined ? {} : { files }),
    })
  }

  // Record the applied rows before the commands run: a failing gate leaves the
  // working tree and the report naming exactly what was applied.
  const procedures: ProcedureRecord[] = [...report.procedures, ...plannedProcedures]
  for (const row of plan.rows) recordOwnerActions(row.row)
  const staged: DependencyReport = { ...assessed, procedures, machineActions, ownerActions }
  const stagedLost = await ownedReportWrite(root, seams, ownership, 'prepare', storedReport, staged)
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
      const failedLost = await ownedReportWrite(root, seams, ownership, 'prepare', staged, {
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
  const finalLost = await ownedReportWrite(root, seams, ownership, 'prepare', staged, finalReport)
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
      machineActions,
      ownerActions,
      completed: finalReport.completedAt !== undefined,
      ready: automated.length > 0,
      report: dependencyReportFile(root),
    }),
    finished: false,
  }
}

/** Revalidate every persisted assessment against the report before publication. */
function storedAssessments(report: DependencyReport): string | undefined {
  const byRow = new Map(report.assessments.map((record) => [record.row, record]))
  const ids = new Set([
    ...report.selected,
    ...(report.procedures ?? []).map((procedure) => procedure.row),
  ])
  for (const id of ids) {
    const row = report.rows.find((entry) => entry.id === id)
    if (row === undefined)
      return `The report selects row "${id}" but carries no checked state; run action "check" again`
    const record = byRow.get(id)
    if (record === undefined) {
      return `Row "${id}" has no recorded upstream-replacement assessment; run action "prepare" with fresh evidence`
    }
    const read = readAssessment(row, record, report.sha)
    if ('remedy' in read) return read.remedy
    const specific = procedureAssessmentRemedy(id, read.record)
    if (specific !== undefined) return specific
  }
  return undefined
}

/**
 * The monitor's merge gate: saved assessments must belong to this pull
 * request, its source revision, its published head, and every applied and
 * selected routine row. Missing, incomplete, or stale evidence blocks merge.
 */
export async function dependencyMergeGate(
  root: string,
  pullRequest: { readonly number: number; readonly headRefOid: string },
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  let report: DependencyReport | undefined
  try {
    report = await readReport(root)
  } catch (error) {
    return {
      ok: false,
      reason: `the saved dependency report is unreadable: ${messageOf(error)}; merge is blocked`,
    }
  }
  if (report === undefined) {
    return {
      ok: false,
      reason:
        'no saved dependency report exists in this checkout; merge is blocked until the dependency check, assessments, and publication are current',
    }
  }
  if (report.pullRequest !== pullRequest.number) {
    return {
      ok: false,
      reason: `the saved dependency report belongs to pull request ${String(report.pullRequest ?? 'none')} rather than #${String(pullRequest.number)}; merge is blocked`,
    }
  }
  if (!COMMIT.test(report.sha)) {
    return {
      ok: false,
      reason: 'the saved dependency report carries no readable source revision; merge is blocked',
    }
  }
  if (report.head === undefined || report.head !== pullRequest.headRefOid) {
    return {
      ok: false,
      reason: `the saved dependency report binds head ${String(report.head ?? 'none')} but the pull request head is ${pullRequest.headRefOid}; fresh research and publication are required before merge`,
    }
  }
  if (report.procedures.length === 0) {
    return {
      ok: false,
      reason:
        'the saved dependency report carries no applied update for this pull request; merge is blocked',
    }
  }
  const assessment = storedAssessments(report)
  if (assessment !== undefined) return { ok: false, reason: assessment }
  const applied = new Set(report.procedures.map((procedure) => procedure.row))
  for (const procedure of report.procedures) {
    const row = report.rows.find((entry) => entry.id === procedure.row)
    if (row === undefined || row.current === null || row.target !== procedure.target) {
      return {
        ok: false,
        reason: `the saved dependency report has no checked update pair for applied row "${procedure.row}"; merge is blocked`,
      }
    }
    const record = report.assessments.find((entry) => entry.row === procedure.row)
    if (
      record === undefined ||
      record.sha !== report.sha ||
      record.current !== row.current ||
      record.target !== procedure.target
    ) {
      return {
        ok: false,
        reason: `row "${procedure.row}" has no current assessment for ${row.current} -> ${procedure.target} on the saved head; merge is blocked`,
      }
    }
  }
  const deferred = deferredRowIds(report.deferred)
  const unapplied = report.selected.find((id) => !deferred.has(id) && !applied.has(id))
  if (unapplied !== undefined) {
    return {
      ok: false,
      reason: `selected row "${unapplied}" has no applied update in the saved report; merge is blocked`,
    }
  }
  return { ok: true }
}

/**
 * Bind a refreshed dependency pull-request head to the saved report after the
 * monitor updated or observed the branch under the checkout lock. The saved
 * applied documents, assessments, and pull request must still match; otherwise
 * fresh research and publication are required. The write is authorized by the
 * writer's live lease attempt and compare-and-set under that lease's state
 * lock; the report records the owning pair and attempt that wrote it.
 */
export async function confirmDependencyHead(
  root: string,
  input: {
    readonly git: CommandRunner
    readonly number: number
    readonly branch: string
    readonly head: string
    readonly ownership: {
      readonly job: string
      readonly runId: string
      readonly attempt: string
    }
    readonly now?: () => number
  },
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  const seams = { now: input.now ?? Date.now }
  const authorityReason = `the refreshed dependency head cannot be bound without the active ${input.ownership.job} lease of run "${input.ownership.runId}" attempt "${input.ownership.attempt}"`
  const lostAuthority = async (): Promise<
    { readonly ok: false; readonly reason: string } | undefined
  > =>
    (await stillOwns(root, seams, input.ownership))
      ? undefined
      : { ok: false, reason: authorityReason }
  const unauthorized = await lostAuthority()
  if (unauthorized !== undefined) return unauthorized

  for (let round = 0; round < 4; round += 1) {
    let report: DependencyReport | undefined
    try {
      report = await readReport(root)
    } catch (error) {
      return {
        ok: false,
        reason: `the saved dependency report is unreadable: ${messageOf(error)}`,
      }
    }
    if (report === undefined) {
      return { ok: false, reason: 'no saved dependency report exists in this checkout' }
    }
    if (report.pullRequest !== input.number) {
      return {
        ok: false,
        reason: `the saved dependency report belongs to pull request ${String(report.pullRequest ?? 'none')} rather than #${String(input.number)}`,
      }
    }
    if (!COMMIT.test(report.sha) || !COMMIT.test(input.head)) {
      return {
        ok: false,
        reason: 'the saved or refreshed dependency revision is not a full commit id',
      }
    }
    if ((report.mismatches ?? []).length > 0) {
      return { ok: false, reason: 'the saved dependency batch carries a document mismatch' }
    }
    const branch = await input.git.run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root })
    if (branch.exitCode !== 0 || branch.stdout.trim() !== input.branch) {
      return {
        ok: false,
        reason: `the automation checkout is not on the refreshed dependency branch "${input.branch}"`,
      }
    }
    const local = await input.git.run('git', ['rev-parse', 'HEAD'], { cwd: root })
    const localHead = local.stdout.trim()
    if (local.exitCode !== 0 || localHead !== input.head) {
      return {
        ok: false,
        reason: `the automation checkout head ${localHead || 'unreadable'} differs from the refreshed head ${input.head}`,
      }
    }
    const containsBase = await input.git.run(
      'git',
      ['merge-base', '--is-ancestor', report.sha, input.head],
      { cwd: root },
    )
    if (containsBase.exitCode !== 0) {
      return {
        ok: false,
        reason: `the refreshed head ${input.head} does not contain the fetched base ${report.sha}`,
      }
    }
    const drift = await appliedDrift(root, report)
    if (drift !== undefined) {
      return { ok: false, reason: driftRemedy(drift) }
    }
    if (report.procedures.length === 0) {
      return { ok: false, reason: 'the saved dependency report carries no applied update' }
    }
    const assessment = storedAssessments(report)
    if (assessment !== undefined) return { ok: false, reason: assessment }
    for (const procedure of report.procedures) {
      const row = report.rows.find((entry) => entry.id === procedure.row)
      if (row === undefined || row.current === null || row.target !== procedure.target) {
        return {
          ok: false,
          reason: `the saved dependency report has no checked update pair for applied row "${procedure.row}"`,
        }
      }
      const record = report.assessments.find((entry) => entry.row === procedure.row)
      if (
        record === undefined ||
        record.sha !== report.sha ||
        record.current !== row.current ||
        record.target !== procedure.target
      ) {
        return {
          ok: false,
          reason: `row "${procedure.row}" has no current assessment for ${row.current} -> ${procedure.target}`,
        }
      }
    }
    if (report.head === input.head) {
      const still = await lostAuthority()
      if (still !== undefined) return still
      return { ok: true }
    }
    const next: DependencyReport = {
      ...report,
      head: input.head,
      gates: [],
      owner: { job: input.ownership.job, runId: input.ownership.runId },
      attempt: input.ownership.attempt,
    }
    const swap = await withStateLock(leaseFile(root, input.ownership.job), async () => {
      if (!(await stillOwns(root, seams, input.ownership))) return 'lost' as const
      const current = await readReport(root)
      if (current === undefined) return 'missing' as const
      if (JSON.stringify(current) !== JSON.stringify(report)) return 'conflict' as const
      if (!(await compareAndSwapJsonFile(dependencyReportFile(root), report, next))) {
        return 'conflict' as const
      }
      const stored = await readReport(root)
      if (
        stored === undefined ||
        stored.head !== input.head ||
        stored.sha !== report.sha ||
        stored.pullRequest !== report.pullRequest ||
        stored.owner?.job !== input.ownership.job ||
        stored.owner?.runId !== input.ownership.runId ||
        stored.attempt !== input.ownership.attempt ||
        (stored.gates ?? []).length !== 0 ||
        stored.procedures.length !== report.procedures.length ||
        stored.assessments.length !== report.assessments.length
      ) {
        return 'proof' as const
      }
      if ((await appliedDrift(root, stored)) !== undefined) return 'proof' as const
      if (storedAssessments(stored) !== undefined) return 'proof' as const
      return 'ok' as const
    })
    if (swap === 'ok') return { ok: true }
    if (swap === 'lost') return { ok: false, reason: authorityReason }
    if (swap === 'missing') {
      return { ok: false, reason: 'no saved dependency report exists in this checkout' }
    }
    if (swap === 'proof') {
      return {
        ok: false,
        reason:
          'the saved dependency report read-back does not bind the refreshed head to intact saved evidence',
      }
    }
  }
  return { ok: false, reason: 'the saved dependency report changed while confirming the head' }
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
  token: string,
  signal?: AbortSignal,
): Promise<
  | { readonly open: false }
  | { readonly open: true; readonly number: number; readonly branch: string }
  | { readonly remedy: string }
> {
  const result = await seams.gh.run(
    'gh',
    ['pr', 'list', '--state', 'open', '--limit', '1000', '--json', 'number,headRefName'],
    { cwd: root, env: appTokenEnv(token), ...(signal === undefined ? {} : { signal }) },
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

const GLOBAL_GATE_COMMANDS: readonly { readonly args: readonly string[] }[] = [
  { args: ['gen'] },
  { args: ['check'] },
  { args: ['gen:check'] },
  { args: ['validate:repo'] },
  { args: ['validate:composition'] },
  { args: ['validate:installer'] },
]

/** Run one globally ordered publication gate command in the automation checkout. */
async function runGlobalGate(
  run: CommandRunner,
  root: string,
  args: readonly string[],
  signal?: AbortSignal,
): Promise<GateRecord> {
  const invocation = commandInvocation('pnpm', args)
  const result = await run.run(invocation.command, invocation.args, {
    cwd: root,
    ...(signal === undefined ? {} : { signal }),
  })
  const firstError =
    result.exitCode === 0 ? undefined : firstLine(result.stderr) || firstLine(result.stdout)
  return {
    command: `pnpm ${args.join(' ')}`,
    exitCode: result.exitCode,
    ...(firstError === undefined || firstError === '' ? {} : { firstError }),
  }
}

/** The entry paths the dependency job owns when it makes the aggregated commit. */
function dependencyOwnedPath(report: DependencyReport, path: string): boolean {
  if (path === INVENTORY_DOCUMENT || path === 'pnpm-lock.yaml') return true
  if (
    path === 'packages/setup/package.json' ||
    path === 'packages/setup/cordis.patch.yml' ||
    path.startsWith('packages/setup/node_modules/@dsh-studio/') ||
    path.startsWith('packages/setup/node_modules/@deepseek-ai/') ||
    path === 'packages/plugin-dependencies/src/host/inventory.generated.ts' ||
    path === 'packages/plugin-dependencies/lib/inventory.generated.js' ||
    path === 'packages/plugin-dependencies/lib/inventory.generated.d.ts'
  ) {
    return true
  }
  for (const procedure of report.procedures) {
    if (procedure.documents.includes(path)) return true
    const owned: Readonly<Record<string, readonly string[]>> = {
      'openspec-assets': ['packages/plugin-openspec/'],
      'openspec-cli': ['packages/plugin-openspec/'],
      'ponytail-assets': ['packages/plugin-ponytail/'],
      'answer-me-with-html': ['packages/plugin-answer-page/'],
      'codex-fork': ['packages/plugin-codex-subagent/'],
      'huashu-design': ['packages/plugin-huashu-design/'],
      'openai-codex': ['packages/plugin-codex-subagent/'],
      'serena-agent': ['packages/setup/defaults.yml', 'packages/setup/cordis.patch.yml'],
      fflate: ['packages/setup/node_modules/fflate/'],
      yaml: ['packages/setup/node_modules/yaml/'],
    }
    for (const prefix of owned[procedure.row] ?? []) {
      if (path === prefix || path.startsWith(prefix)) return true
    }
    if (path.startsWith('packages/setup/node_modules/@dsh-studio/')) return true
  }
  return false
}

/** Parse `git status --porcelain` paths. */
function porcelainPaths(stdout: string): string[] {
  const paths: string[] = []
  for (const line of stdout.split(/\r?\n/u)) {
    if (line.trim().length < 4) continue
    let path = line.slice(3).trim()
    const arrow = path.indexOf(' -> ')
    if (arrow !== -1) path = path.slice(arrow + 4)
    path = path.replace(/^"|"$/gu, '')
    if (path !== '') paths.push(path)
  }
  return [...new Set(paths)].sort()
}

/** The JSON package version in one git revision, when readable. */
async function versionAt(
  git: CommandRunner,
  root: string,
  revision: string,
  path: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const shown = await git.run('git', ['show', `${revision}:${path}`], {
    cwd: root,
    ...(signal === undefined ? {} : { signal }),
  })
  if (shown.exitCode !== 0) return undefined
  try {
    const parsed: unknown = JSON.parse(shown.stdout)
    return isRecord(parsed) && typeof parsed.version === 'string' ? parsed.version : undefined
  } catch {
    return undefined
  }
}

/** Refuse any shared-version change or release-note path before publication. */
async function versionGuard(
  seams: DependencySeams,
  root: string,
  changed: readonly string[],
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (
    changed.some(
      (path) =>
        /(^|\/)(CHANGELOG|RELEASE|release-notes)(\.|$)/iu.test(path) ||
        path.startsWith('docs/releas'),
    )
  ) {
    return 'The dependency batch touches a release-note path; the shared version and release notes are an owner release decision, so nothing was pushed'
  }
  const manifests = new Set<string>(['package.json'])
  for (const path of changed) {
    if (/^(?:packages\/[^/]+\/)?package\.json$/u.test(path)) manifests.add(path)
  }
  for (const manifest of manifests) {
    let local: unknown
    try {
      local = JSON.parse(await readFile(join(root, manifest), 'utf8'))
    } catch {
      continue
    }
    if (!isRecord(local) || typeof local.version !== 'string') continue
    const base = await versionAt(seams.git, root, 'origin/main', manifest, signal)
    if (base === undefined) {
      return `The shared version of origin/main:${manifest} could not be read; nothing was pushed`
    }
    if (local.version !== base) {
      return `The dependency batch changes the shared version of ${manifest} from ${base} to ${local.version}; a version bump is a release decision, so nothing was pushed`
    }
  }
  return undefined
}

/** The Markdown body of the aggregated dependency pull request. */
async function pullRequestBody(root: string, report: DependencyReport): Promise<string> {
  let risks: ReadonlyMap<string, string> = new Map()
  let ownerDocuments: ReadonlyMap<string, string> = new Map()
  try {
    const parsed: unknown = parseYaml(await readFile(join(root, INVENTORY_DOCUMENT), 'utf8'))
    if (isRecord(parsed) && Array.isArray(parsed.rows)) {
      const found = new Map<string, string>()
      const documents = new Map<string, string>()
      for (const entry of parsed.rows) {
        if (!isRecord(entry) || typeof entry.id !== 'string') continue
        if (typeof entry.risk === 'string') found.set(entry.id, entry.risk)
        if (isRecord(entry.owner) && typeof entry.owner.document === 'string') {
          documents.set(entry.id, entry.owner.document)
        }
      }
      risks = found
      ownerDocuments = documents
    }
  } catch {
    risks = new Map()
    ownerDocuments = new Map()
  }
  const updated: string[] = []
  const assessments = new Map(report.assessments.map((record) => [record.row, record]))
  for (const procedure of report.procedures) {
    const row = report.rows.find((entry) => entry.id === procedure.row)
    const owning = [...procedure.documents].filter((path) => path !== INVENTORY_DOCUMENT)
    const owningDocument =
      owning.length === 0
        ? `\`${ownerDocuments.get(procedure.row) ?? INVENTORY_DOCUMENT}\``
        : owning.map((path) => `\`${path}\``).join(', ')
    const record = assessments.get(procedure.row)
    const decision =
      record === undefined
        ? ''
        : record.comparison === 'no-overlap'
          ? ' — assessment: no-overlap'
          : ` — decisions: ${record.findings
              .map((finding) => {
                const detail =
                  finding.decision === 'retire'
                    ? `retire (replacement: ${finding.replacement ?? 'unspecified'}${finding.change === undefined ? '' : `, OpenSpec change ${finding.change}`})`
                    : `retain (gap: ${finding.gap ?? 'unspecified'})`
                return `${finding.capability} -> ${detail}`
              })
              .join('; ')}`
    updated.push(
      `- \`${procedure.row}\`: ${row?.current ?? '?'} -> ${procedure.target} (${owningDocument})${decision}`,
    )
  }
  const checks = report.gates.map(
    (gate) =>
      `- \`${gate.command}\`: exit ${String(gate.exitCode)}${gate.firstError === undefined ? '' : ` (${gate.firstError})`}`,
  )
  const machineActions = (report.machineActions ?? []).map(
    (action) =>
      `- \`${action.row}\`: \`${action.command}\` -> exit ${String(action.exitCode)}${action.firstError === undefined ? '' : ` (${action.firstError})`}`,
  )
  const ownerActions = (report.ownerActions ?? []).map(
    (action) => `- \`${action.row}\`: owner action \`${action.action}\` (${action.reason})`,
  )
  const skipped = report.skipped.map((row) => `- \`${row.id}\`: ${row.state} — ${row.reason}`)
  const skippedIds = new Set(report.skipped.map((row) => row.id))
  for (const item of report.deferred) {
    const rows = [item.row, ...item.deferredRows].filter((id) => !skippedIds.has(id))
    for (const id of rows) skippedIds.add(id)
    if (rows.length === 0) continue
    skipped.push(
      `- ${rows.map((id) => `\`${id}\``).join(', ')}: deferred — pending migration of \`${item.plugin}\` (${item.capability}): ${item.nextAction}`,
    )
  }
  const riskLines: string[] = []
  for (const procedure of report.procedures) {
    const risk = risks.get(procedure.row)
    if (risk !== undefined) riskLines.push(`- \`${procedure.row}\`: ${risk}`)
  }
  for (const item of report.deferred) {
    riskLines.push(
      `- Deferred retirement \`${item.row}\` / \`${item.plugin}\` (${item.capability}) — replacement: ${item.replacement}; ${item.nextAction}${item.change === undefined ? '' : ` [OpenSpec change: ${item.change}]`}${item.pullRequest === undefined ? '' : ` [implementation PR #${String(item.pullRequest)}]`}`,
    )
  }
  const section = (heading: string, lines: readonly string[]): string =>
    `## ${heading}\n${lines.length === 0 ? '- None' : lines.join('\n')}`
  return [
    section('Updated', updated),
    section('Checks', checks),
    section('Machine actions', [...machineActions, ...ownerActions]),
    section('Skipped', skipped),
    section('Risks', riskLines),
    '',
  ].join('\n\n')
}

/** The current publication journal state for one report date. */
async function dependencyPublicationEntry(
  root: string,
  date: string,
): Promise<
  | {
      readonly phase: string
      readonly number?: number
      readonly attempt?: string
      readonly commit?: string
    }
  | undefined
> {
  const journal = await readJournal(root)
  const entries = (journal?.entries ?? []).filter(
    (entry) => entry.kind === 'publication' && entry.key === `dependency-pr/${date}`,
  )
  const confirmed = entries.find((entry) => entry.phase === 'confirmed')
  const attempted = [...entries].reverse().find((entry) => entry.phase === 'attempted')
  const chosen = confirmed ?? attempted
  if (chosen === undefined) return undefined
  const number = chosen.data?.['number']
  const commit = chosen.data?.['commit']
  return {
    phase: chosen.phase,
    ...(typeof number === 'number' ? { number } : {}),
    ...(chosen.attempt === undefined ? {} : { attempt: chosen.attempt }),
    ...(typeof commit === 'string' && COMMIT.test(commit) ? { commit } : {}),
  }
}

async function recordDependencyPublication(
  root: string,
  input: {
    readonly runId: string
    readonly date: string
    readonly revision: string
    readonly branch: string
    readonly phase: 'attempted' | 'confirmed'
    readonly attempt: string
    readonly number?: number
    readonly commit?: string
  },
): Promise<void> {
  await appendJournalEntry(root, {
    kind: 'publication',
    key: `dependency-pr/${input.date}`,
    phase: input.phase,
    runId: input.runId,
    owner: { job: JOB, runId: input.runId },
    attempt: input.attempt,
    data: {
      destination: `pr/${input.branch}`,
      revision: input.revision,
      branch: input.branch,
      ...(input.number === undefined ? {} : { number: input.number }),
      ...(input.commit === undefined ? {} : { commit: input.commit }),
    },
  })
}

/** The published commit of one dependency branch, or a refusal naming why it is unreadable. */
async function committedHead(
  git: CommandRunner,
  root: string,
  fallback: string | undefined,
  signal?: AbortSignal,
): Promise<{ readonly commit: string } | { readonly remedy: string }> {
  const shown = await git.run('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    ...(signal === undefined ? {} : { signal }),
  })
  const sha = shown.stdout.trim()
  if (shown.exitCode !== 0 || !COMMIT.test(sha)) {
    return {
      remedy: `The dependency branch head could not be read after preparing the commit: ${firstLine(shown.stderr)}`,
    }
  }
  if (fallback !== undefined && sha !== fallback) {
    return {
      remedy: `The dependency branch head ${sha} does not match the recorded publication commit ${fallback}; nothing was pushed`,
    }
  }
  return { commit: sha }
}

/**
 * Read back one dependency pull request and require the exact app author,
 * branch/base, open state, both labels, body sections, and published head.
 * Creation, adoption, and journal-confirmed recovery all pass through here.
 */
async function approvedPullRequestReadback(
  seams: DependencySeams,
  root: string,
  token: string,
  number: number,
  branch: string,
  expectedHead: string,
  signal?: AbortSignal,
): Promise<{ readonly ok: true } | { readonly remedy: string }> {
  const viewed = await seams.gh.run(
    'gh',
    [
      'pr',
      'view',
      String(number),
      '--json',
      'number,headRefName,headRefOid,baseRefName,body,labels,author,state',
    ],
    { cwd: root, env: appTokenEnv(token), ...(signal === undefined ? {} : { signal }) },
  )
  let readback: unknown
  try {
    readback = viewed.exitCode === 0 ? JSON.parse(viewed.stdout) : undefined
  } catch {
    readback = undefined
  }
  if (!isRecord(readback)) {
    return {
      remedy: `The dependency pull request #${String(number)} could not be read back: ${firstLine(viewed.stderr)}`,
    }
  }
  const labels = Array.isArray(readback.labels)
    ? readback.labels
        .map((entry) =>
          typeof entry === 'string'
            ? entry
            : isRecord(entry) && typeof entry.name === 'string'
              ? entry.name
              : '',
        )
        .filter((name) => name !== '')
    : []
  const author =
    isRecord(readback.author) && typeof readback.author.login === 'string'
      ? {
          login: readback.author.login,
          ...(typeof readback.author.id === 'number' || typeof readback.author.id === 'string'
            ? { id: readback.author.id }
            : {}),
          ...(typeof readback.author.type === 'string' ? { type: readback.author.type } : {}),
          ...(typeof readback.author.is_bot === 'boolean'
            ? { is_bot: readback.author.is_bot }
            : {}),
        }
      : undefined
  const identity = await readIdentity(root)
  if (identity === undefined) {
    return {
      remedy:
        'The GitHub App identity is not recorded in the automation checkout; run backlog_admin with action "bootstrap" from the main checkout before publishing the dependency pull request',
    }
  }
  const appOk =
    author !== undefined &&
    isAppLogin(author.login, identity.appLogin, author.is_bot === true || author.type === 'Bot')
  const config = seams.readConfig(root)
  const readbackBody = typeof readback.body === 'string' ? readback.body : ''
  const bodyOk =
    readbackBody !== '' &&
    ['## Updated', '## Checks', '## Machine actions', '## Skipped', '## Risks'].every((heading) =>
      readbackBody.includes(heading),
    ) &&
    !ISSUE_CLOSING_REF.test(readbackBody) &&
    privateBodyData(readbackBody) === undefined
  if (
    readback.number !== number ||
    readback.headRefName !== branch ||
    readback.headRefOid !== expectedHead ||
    readback.baseRefName !== 'main' ||
    readback.state !== 'OPEN' ||
    !appOk ||
    !labels.includes(config.labels.automation) ||
    !labels.includes(config.labels.dependencies) ||
    !bodyOk
  ) {
    return {
      remedy: `The dependency pull request #${String(number)} read-back does not show the app author, both labels, the published head ${expectedHead}, the dependency branch/base, and the five required body sections; inspect it and do not create a duplicate`,
    }
  }
  return { ok: true }
}

/** Find an already created PR for the dependency branch after a lost response. */
async function listedPullRequestNumber(
  gh: CommandRunner,
  root: string,
  token: string,
  branch: string,
  signal?: AbortSignal,
): Promise<number | undefined> {
  const listed = await gh.run(
    'gh',
    ['pr', 'list', '--state', 'all', '--head', branch, '--limit', '1', '--json', 'number'],
    { cwd: root, env: appTokenEnv(token), ...(signal === undefined ? {} : { signal }) },
  )
  if (listed.exitCode !== 0) return undefined
  try {
    const parsed: unknown = JSON.parse(listed.stdout)
    if (!Array.isArray(parsed)) return undefined
    const found = parsed.find((entry) => isRecord(entry) && typeof entry.number === 'number')
    return isRecord(found) ? (found.number as number) : undefined
  } catch {
    return undefined
  }
}

/** The `open` action: every guard that must hold before publication. */
async function openAction(
  seams: DependencySeams,
  root: string,
  ownership: BatchOwnership,
  targetSha: string,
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
  let publication = await dependencyPublicationEntry(root, report.date)
  const head = await readHead(seams.git, root, signal)
  const recoveryHead = publication?.commit
  if ((head !== report.sha && head !== recoveryHead) || targetSha !== report.sha) {
    return {
      result: failure(
        'open',
        'stale',
        `The checkout HEAD ${head} or fetched origin/main ${targetSha} moved from the report's ${report.sha}; run action "check" and "prepare" again so the report matches the fetched tree`,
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
  const mismatch = report.mismatches?.[0]
  if (mismatch !== undefined) {
    return { result: failure('open', 'tree', mismatch.reason), finished: false }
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
  const gateProcedures = report.procedures.filter(
    (procedure) => (PROCEDURES.get(procedure.row)?.steps.length ?? 0) > 0,
  )
  if (gateProcedures.length > 0 && report.gates.length === 0) {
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
  const automated = routine.filter((id) => !ownerOnlyProcedure(PROCEDURES.get(id)))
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
  const unapplied = automated.find((id) => !appliedRows.has(id))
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
  if (automated.length === 0) {
    if (!(await stillOwns(root, seams, ownership))) return leaseLost('open')
    const ownedReport = await handedOff(root, report, ownership)
    const ownedLost = await ownedReportWrite(root, seams, ownership, 'open', report, ownedReport)
    if (ownedLost !== undefined) return ownedLost
    await journalBatch(root, ownedReport, 'consumed', ownership.attempt)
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
  const token = await seams.token(root, signal)
  const config = seams.readConfig(root)
  const branch = `${BRANCH_PREFIX}${report.date}`
  const existing = await findOpenPullRequest(seams, root, token, signal)
  if ('remedy' in existing) {
    return { result: failure('open', 'github', existing.remedy), finished: false }
  }
  if (existing.open) {
    if (
      existing.branch === branch &&
      publication?.phase === 'attempted' &&
      publication.attempt !== undefined
    ) {
      // Recovered below through the same read-back validation as a create.
    } else {
      return {
        result: failure(
          'open',
          'pull-request',
          `Dependency pull request #${String(existing.number)} on \`${existing.branch}\` is already open; close or merge it before the next batch`,
        ),
        finished: false,
      }
    }
  }
  // A new owner taking over the prepared batch is journaled before its first
  // report write, and every write below carries the live owner pair and attempt.
  if (reportOwner(report).runId !== ownership.runId) {
    if (!(await stillOwns(root, seams, ownership))) return leaseLost('open')
    await journalBatch(root, report, 'expired')
  }
  const bound: DependencyReport = {
    ...report,
    owner: { job: ownership.job, runId: ownership.runId },
    attempt: ownership.attempt,
  }
  // The publication gate runs in one fixed order; the first non-zero result
  // stops the run, persists its evidence, leaves edits uncommitted, and opens nothing.
  const gates: GateRecord[] = [...report.gates]
  for (const command of GLOBAL_GATE_COMMANDS) {
    if (!(await stillOwns(root, seams, ownership))) return leaseLost('open')
    const gate = await runGlobalGate(seams.run, root, command.args, signal)
    gates.push(gate)
    if (gate.exitCode !== 0) {
      const failedLost = await ownedReportWrite(root, seams, ownership, 'open', report, {
        ...bound,
        gates,
      })
      if (failedLost !== undefined) return failedLost
      return {
        result: failure(
          'open',
          'command',
          `\`${gate.command}\` exited ${String(gate.exitCode)}${gate.firstError === undefined ? '' : `: ${gate.firstError}`}; the gate stopped the run and no pull request was opened`,
        ),
        finished: false,
      }
    }
  }
  const machineActions: MachineActionRecord[] = [...(report.machineActions ?? [])]
  for (const id of automated) {
    const verify = PROCEDURES.get(id)?.verify
    if (verify === undefined) {
      return {
        result: failure(
          'open',
          'procedure',
          `Row "${id}" has no individual verification command; add its Host-owned verification before publication`,
        ),
        finished: false,
      }
    }
    const pair = updatePair(report, id)
    if ('remedy' in pair)
      return { result: failure('open', 'assessment', pair.remedy), finished: false }
    if (!(await stillOwns(root, seams, ownership))) return leaseLost('open')
    const result = await runProcedureCommand({
      run: seams.run,
      root,
      row: id,
      command: verify,
      pair,
      ...(signal === undefined ? {} : { signal }),
    })
    const { label, ...record } = result
    machineActions.push(record)
    const gate: GateRecord = {
      command: label,
      exitCode: result.exitCode,
      ...(result.firstError === undefined ? {} : { firstError: result.firstError }),
    }
    gates.push(gate)
    if (gate.exitCode !== 0) {
      const failedLost = await ownedReportWrite(root, seams, ownership, 'open', report, {
        ...bound,
        gates,
        machineActions,
      })
      if (failedLost !== undefined) return failedLost
      return {
        result: failure(
          'open',
          'command',
          `\`${gate.command}\` exited ${String(gate.exitCode)}${gate.firstError === undefined ? '' : `: ${gate.firstError}`}; the row verification stopped the run and no pull request was opened`,
        ),
        finished: false,
      }
    }
  }
  if (!(await stillOwns(root, seams, ownership))) return leaseLost('open')
  const persisted: DependencyReport = { ...bound, gates, machineActions }
  const persistedLost = await ownedReportWrite(root, seams, ownership, 'open', report, persisted)
  if (persistedLost !== undefined) return persistedLost

  const status = await seams.git.run('git', ['status', '--porcelain'], {
    cwd: root,
    ...(signal === undefined ? {} : { signal }),
  })
  if (status.exitCode !== 0) {
    return {
      result: failure(
        'open',
        'git',
        `The automation checkout status could not be read: ${firstLine(status.stderr)}; nothing was pushed`,
      ),
      finished: false,
    }
  }
  const ownedChanged = porcelainPaths(status.stdout).filter((path) =>
    dependencyOwnedPath(report, path),
  )
  if (ownedChanged.length === 0 && publication === undefined && !existing.open) {
    const consumedLost = await ownedReportWrite(root, seams, ownership, 'open', persisted, {
      ...persisted,
      pullRequest: null,
    })
    if (consumedLost !== undefined) return consumedLost
    if (!(await stillOwns(root, seams, ownership))) return leaseLost('open')
    await journalBatch(
      root,
      await handedOff(root, persisted, ownership),
      'consumed',
      ownership.attempt,
    )
    return {
      result: success('open', {
        sha: report.sha,
        ready: true,
        completed: false,
        pullRequest: null,
        selected: report.selected,
        applied: report.procedures,
        deferred: report.deferred,
        note: 'Every guard passed; the batch changed no repository file and opened no pull request',
      }),
      finished: true,
    }
  }
  const guard = await versionGuard(seams, root, ownedChanged, signal)
  if (guard !== undefined) {
    return { result: failure('open', 'version', guard), finished: false }
  }
  const pullRequestBodyText = await pullRequestBody(root, persisted)
  if (ISSUE_CLOSING_REF.test(pullRequestBodyText)) {
    return {
      result: failure(
        'open',
        'publication',
        'The dependency pull request body contains a GitHub issue-closing keyword (Fixes, Closes, Resolves); remove it from the saved assessment or inventory text before publishing, nothing was committed, pushed, or opened',
      ),
      finished: false,
    }
  }
  const privateData = privateBodyData(pullRequestBodyText)
  if (privateData !== undefined) {
    return {
      result: failure(
        'open',
        'publication',
        `The dependency pull request body contains ${privateData}; remove private local paths, credentials, or session data from the saved assessment or inventory text before publishing, nothing was committed, pushed, or opened`,
      ),
      finished: false,
    }
  }
  let publishedHead = publication?.commit ?? report.sha
  if (ownedChanged.length > 0) {
    const currentBranch = await seams.git.run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: root,
      ...(signal === undefined ? {} : { signal }),
    })
    if (currentBranch.exitCode !== 0 || currentBranch.stdout.trim() !== branch) {
      let switched = await seams.git.run('git', ['switch', '-c', branch], {
        cwd: root,
        ...(signal === undefined ? {} : { signal }),
      })
      if (switched.exitCode !== 0) {
        switched = await seams.git.run('git', ['switch', branch], {
          cwd: root,
          ...(signal === undefined ? {} : { signal }),
        })
        if (switched.exitCode === 0) {
          const branchHead = await readHead(seams.git, root, signal)
          const allowedHeads = new Set([
            report.sha,
            ...(publication?.commit === undefined ? [] : [publication.commit]),
          ])
          if (!allowedHeads.has(branchHead)) {
            return {
              result: failure(
                'open',
                'git',
                `The existing dependency branch \`${branch}\` points at ${branchHead}, which matches neither the verified base ${report.sha} nor the recorded publication commit; nothing was committed or pushed`,
              ),
              finished: false,
            }
          }
        }
      }
      if (switched.exitCode !== 0) {
        return {
          result: failure(
            'open',
            'git',
            `The dependency branch \`${branch}\` could not be created: ${firstLine(switched.stderr)}`,
          ),
          finished: false,
        }
      }
    }
    const title = `chore(deps): update plugin dependencies — ${report.date}`
    const added = await seams.git.run('git', ['add', '--', ...ownedChanged], {
      cwd: root,
      ...(signal === undefined ? {} : { signal }),
    })
    if (added.exitCode !== 0) {
      return {
        result: failure(
          'open',
          'git',
          `The dependency-owned paths could not be staged: ${firstLine(added.stderr)}`,
        ),
        finished: false,
      }
    }
    const staged = await seams.git.run('git', ['diff', '--cached', '--name-only'], {
      cwd: root,
      ...(signal === undefined ? {} : { signal }),
    })
    if (staged.exitCode !== 0) {
      return {
        result: failure(
          'open',
          'git',
          `The staged dependency batch could not be inspected: ${firstLine(staged.stderr)}; nothing was committed or pushed`,
        ),
        finished: false,
      }
    }
    const stagedPaths = staged.stdout
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line !== '')
    const unexpected = stagedPaths.filter((path) => !ownedChanged.includes(path))
    if (unexpected.length > 0) {
      return {
        result: failure(
          'open',
          'path',
          `The git index carries files outside the prepared dependency batch (${unexpected.join(', ')}); unstage them before publishing, nothing was committed or pushed`,
        ),
        finished: false,
      }
    }
    const committed = await seams.git.run('git', ['commit', '-m', title], {
      cwd: root,
      ...(signal === undefined ? {} : { signal }),
    })
    if (committed.exitCode !== 0) {
      return {
        result: failure(
          'open',
          'git',
          `The dependency batch could not be committed: ${firstLine(committed.stderr)}`,
        ),
        finished: false,
      }
    }
    const afterCommit = await committedHead(seams.git, root, undefined, signal)
    if ('remedy' in afterCommit)
      return { result: failure('open', 'git', afterCommit.remedy), finished: false }
    publishedHead = afterCommit.commit
  }
  const pushUrl = await appPushUrl({
    root,
    git: seams.git,
    ...(signal === undefined ? {} : { signal }),
  }).catch((error: unknown) => error as Error)
  if (pushUrl instanceof Error) {
    return { result: failure('open', 'git', pushUrl.message), finished: false }
  }
  const attempt =
    publication?.phase === 'attempted' &&
    publication.commit === publishedHead &&
    publication.attempt !== undefined
      ? publication.attempt
      : randomUUID()
  if (publication?.phase !== 'attempted' || publication.commit !== publishedHead) {
    await recordDependencyPublication(root, {
      runId: reportOwner(report).runId,
      date: report.date,
      revision: report.sha,
      branch,
      phase: 'attempted',
      attempt,
      commit: publishedHead,
    })
    publication = { phase: 'attempted', attempt, commit: publishedHead }
  }
  const pushed = await seams.git.run(
    'git',
    ['push', pushUrl, `refs/heads/${branch}:refs/heads/${branch}`],
    {
      cwd: root,
      env: pushEnvironment(token),
      ...(signal === undefined ? {} : { signal }),
    },
  )
  if (pushed.exitCode !== 0) {
    return {
      result: failure(
        'open',
        'git',
        `The dependency branch \`${branch}\` could not be pushed: ${firstLine(pushed.stderr)}; no force-push was attempted`,
      ),
      finished: false,
    }
  }
  let created: number | undefined
  if (publication?.phase === 'confirmed' && publication.number !== undefined) {
    created = publication.number
  } else {
    created = await listedPullRequestNumber(seams.gh, root, token, branch, signal)
    if (created === undefined) {
      const title = `chore(deps): update plugin dependencies — ${report.date}`
      const body = pullRequestBodyText
      const result = await seams.gh.run(
        'gh',
        [
          'pr',
          'create',
          '--base',
          'main',
          '--head',
          branch,
          '--title',
          title,
          '--body',
          body,
          '--label',
          config.labels.automation,
          '--label',
          config.labels.dependencies,
        ],
        { cwd: root, env: appTokenEnv(token), ...(signal === undefined ? {} : { signal }) },
      )
      if (result.exitCode === 0) {
        const match = /(?:\/pull\/)?(\d+)\s*$/u.exec(result.stdout.trim())
        if (match?.[1] !== undefined) created = Number(match[1])
      }
      if (created === undefined) {
        created = await listedPullRequestNumber(seams.gh, root, token, branch, signal)
      }
      if (created === undefined) {
        return {
          result: failure(
            'open',
            'github',
            `The dependency pull request could not be created: ${result.exitCode === 0 ? 'unreadable response' : firstLine(result.stderr)}; the journal keeps the attempt for reconciliation`,
          ),
          finished: false,
        }
      }
    }
  }
  if (created === undefined) {
    return {
      result: failure('open', 'github', 'The dependency pull request number could not be read'),
      finished: false,
    }
  }
  const readback = await approvedPullRequestReadback(
    seams,
    root,
    token,
    created,
    branch,
    publishedHead,
    signal,
  )
  if ('remedy' in readback) {
    return { result: failure('open', 'publication', readback.remedy), finished: false }
  }
  if (
    publication?.phase !== 'confirmed' ||
    publication.number !== created ||
    publication.commit !== publishedHead
  ) {
    await recordDependencyPublication(root, {
      runId: reportOwner(report).runId,
      date: report.date,
      revision: report.sha,
      branch,
      phase: 'confirmed',
      attempt,
      number: created,
      commit: publishedHead,
    })
  }
  const pullRequestNumber: number | null = created
  if (!(await stillOwns(root, seams, ownership))) return leaseLost('open')
  const finalReport: DependencyReport = {
    ...persisted,
    pullRequest: pullRequestNumber,
    ...(pullRequestNumber === null ? {} : { head: publishedHead }),
  }
  const finalLost = await ownedReportWrite(root, seams, ownership, 'open', persisted, finalReport)
  if (finalLost !== undefined) return finalLost
  if (!(await stillOwns(root, seams, ownership))) return leaseLost('open')
  await journalBatch(
    root,
    await handedOff(root, finalReport, ownership),
    'consumed',
    ownership.attempt,
  )
  return {
    result: success('open', {
      sha: report.sha,
      ready: true,
      completed: false,
      pullRequest: pullRequestNumber,
      branch,
      title: `chore(deps): update plugin dependencies — ${report.date}`,
      selected: report.selected,
      applied: report.procedures,
      deferred: report.deferred,
      note: 'Every guard passed and the aggregated app-authored pull request is open',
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
  action: (
    ownership: BatchOwnership,
    targetSha: string,
    signal: AbortSignal | undefined,
  ) => Promise<RunOutcome>,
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
    async (branch): Promise<{ branch: string; outcome: RunOutcome }> => {
      let token: string
      try {
        token = await seams.token(root, options.signal)
      } catch (error) {
        return {
          branch,
          outcome: {
            result: failure(
              'run',
              'github',
              `The GitHub App installation token could not be minted: ${messageOf(error)}`,
            ),
            finished: true,
          },
        }
      }
      const fetched = await seams.git.run('git', ['fetch', '--quiet', 'origin', 'main'], {
        cwd: root,
        env: pushEnvironment(token),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
      if (fetched.exitCode !== 0) {
        return {
          branch,
          outcome: {
            result: failure(
              'run',
              'stale',
              `Fetching origin/main failed in the dependency checkout: ${firstLine(fetched.stderr)}; nothing was changed`,
            ),
            finished: true,
          },
        }
      }
      const remote = await seams.git.run('git', ['rev-parse', 'origin/main'], {
        cwd: root,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
      const target = remote.stdout.trim()
      if (remote.exitCode !== 0 || !/^[0-9a-f]{40}$/u.test(target)) {
        return {
          branch,
          outcome: {
            result: failure(
              'run',
              'stale',
              `The fetched origin/main could not be read (git exit ${String(remote.exitCode)}): ${firstLine(remote.stderr)}`,
            ),
            finished: true,
          },
        }
      }
      return { branch, outcome: await action(ownership, target, options.signal) }
    },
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
  return { branch: lock.value.branch, ...lock.value.outcome.result }
}

/**
 * Build the `backlog_dependency` tool. Every action holds the dependency lease
 * and the one checkout lock; nothing runs at registration.
 */
export function buildDependencyTool(seams: DependencySeams): ToolDefinition {
  return {
    name: 'backlog_dependency',
    description:
      'Run one dependency update batch in the automation checkout. "check" fetches origin/main, checks the target checkout inventory through the shared read-only contract, and records every row, the selected updates, and the skipped rows. "prepare" validates the skill\'s upstream-replacement assessments for the whole selection, persists them before any procedure, defers every retire finding and its dependent rows to the normal OpenSpec process, and applies only the remaining supported row procedures. "open" refuses an unsupported row, stale or incomplete evidence, an already-open dependency pull request, or a failed gate; after the ordered publication gate and read-back it commits the dependency-owned paths, pushes the branch, and creates one app-authored labelled pull request. Every action holds the dependency lease and the one checkout lock.',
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
          'One upstream-replacement assessment per selected row for "prepare": row, sha, current, target, sources, and either comparison "no-overlap" or comparison "findings" with a findings list. Each finding requires capability, local, decision ("retire" or "retain"), and rationale; retire also requires replacement (optional change, pullRequest, evidence), and retain requires gap and evidence. A huashu-design assessment must include a finding whose capability names the adapter description and whose local names the huashu-design adapter; use retain when the description stays in sync or retire when changed triggers or scope follow the normal OpenSpec process. An answer-me-with-html assessment must include a finding whose capability is exactly "adapter policy" and whose local is "@dsh-studio/plugin-answer-page" or "packages/plugin-answer-page/src/host/index.ts"; use retain when the policy stays compatible or retire to route changed triggers, render flow, or CLI flags through the normal OpenSpec process.',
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
      const outcome = await withRun(
        seams,
        root,
        runId,
        options,
        async (ownership, targetSha, signal) => {
          if (action === 'check') return checkAction(seams, root, ownership, targetSha, signal)
          if (action === 'prepare') {
            return prepareAction(seams, root, ownership, assessments, targetSha, signal)
          }
          return openAction(seams, root, ownership, targetSha, signal)
        },
      )
      return { ...outcome, action }
    },
  }
}
