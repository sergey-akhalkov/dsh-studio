import { type Dirent, readdirSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import {
  type ArchiveProducer,
  archivedDate,
  artifactPresent,
  artifactReadMessage,
  type CapabilitySummary,
  type ChangePhase,
  type ChangePresence,
  type CommitFact,
  canonicalRoot,
  capabilityReadMessage,
  changePhase,
  commitFor,
  containedArtifact,
  containedItem,
  type DeltaSpecFile,
  deltaSpecFiles,
  type GitLogEntry,
  isoMtime,
  listWorkspaceCapabilities,
  newestModified,
  planningRoot,
  proposalSummary,
  purposeSection,
  type ReviewView,
  readGitLog,
  readWorkspaceChangeRows,
  requireSafeCliName,
  runOpenSpecJson,
  scanArchiveProducers,
  specsRoot,
  type WorkspaceChangeRow,
  type WorkspaceReadOptions,
} from './change-list.js'
import { type DeliveryFact, readDeliveryFact } from './delivery-record.js'

/**
 * Read one change's planning artifacts and the workspace's capability specs.
 *
 * Lists and counts come from the documented CLI; artifact bodies come from
 * files, because no CLI command returns them. Every path is built by joining
 * under the session workspace's own `openspec/` root and checked after
 * resolution, and the item name must first appear in the CLI's list for the
 * matching family, so a request never contributes a filesystem path. Reads then
 * canonicalize the real path and refuse anything outside the workspace's own
 * OpenSpec root, so a symlink or junction cannot serve a file from elsewhere.
 */

/** One delta spec of a change, with that file's ISO last-modified time. */
export interface DeltaSpec {
  readonly capability: string
  readonly body: string
  readonly modified: string
}

/** The operation a delta section declares. */
export type DeltaOperation = 'ADDED' | 'MODIFIED' | 'REMOVED' | 'RENAMED'

/** One requirement with its scenarios, as the CLI reports it. */
export interface Requirement {
  readonly name: string
  readonly text: string
  readonly scenarios: ReadonlyArray<{ readonly name: string; readonly rawText: string }>
}

/** One parsed delta section; `RENAMED` carries a pair and no requirements. */
export interface Delta {
  readonly capability: string
  readonly operation: DeltaOperation
  readonly requirements: readonly Requirement[]
  readonly rename?: { readonly from: string; readonly to: string }
}

/** One task file the checklist parses, addressed workspace-relative. */
export interface TaskFile {
  readonly path: string
  readonly body: string
  /** The file's own ISO modification time; absent on an older host. */
  readonly modified?: string
}

/** The one artifact a detail response can carry before the rest arrive. */
export type ChangeArtifactKind = 'proposal' | 'design' | 'specs' | 'tasks'

/** Everything the change view renders for one CLI-reported change. */
export interface WorkspaceChangeDetail {
  readonly name: string
  readonly status: WorkspaceChangeRow['status']
  readonly phase: ChangePhase
  readonly completedTasks: number
  readonly totalTasks: number
  readonly archived: boolean
  readonly archivedAt: string | null
  readonly summary: string | null
  readonly modified: string | null
  readonly commit: CommitFact | null
  readonly presence: ChangePresence
  readonly delivery: DeliveryFact
  readonly artifacts: {
    readonly proposal: string | null
    readonly design: string | null
    readonly tasks: string | null
  }
  readonly specs: DeltaSpec[]
  readonly deltas: Delta[]
  readonly taskFiles: TaskFile[]
  /** The artifact this response already carries; the rest are deferred. */
  readonly initial?: ChangeArtifactKind
  /** Task files the local walk found; their bodies may still be deferred. */
  readonly taskFilePaths?: readonly string[]
  readonly review?: ReviewView
}

/** The header and file artifacts of one change, before its named CLI reads. */
export type WorkspaceChangeHeader = Omit<
  WorkspaceChangeDetail,
  'deltas' | 'taskFiles' | 'commit'
> & {
  /** Archived deltas parse from the files the header already read. */
  readonly deltas?: Delta[]
  readonly taskFiles?: TaskFile[]
}

/** The read an opened change still needs after its header and artifacts paint. */
export interface WorkspaceChangeExtra {
  readonly commit: CommitFact | null
  readonly deltas: Delta[]
  readonly taskFiles: TaskFile[]
}

/** The deferred artifact bodies of one change. */
export interface WorkspaceChangeBodies {
  readonly artifacts: {
    readonly proposal: string | null
    readonly design: string | null
    readonly tasks: string | null
  }
  readonly specs: DeltaSpec[]
  /** Archived deltas parse from the bodies read here. */
  readonly deltas?: Delta[]
  readonly summary: string | null
  readonly taskFilePaths: string[]
}

/** One archived change that produced a capability, with its commit facts. */
export interface CapabilityHistoryEntry {
  readonly name: string
  readonly date: string
  readonly completedTasks: number
  readonly totalTasks: number
  readonly commit: CommitFact | null
}

/** One row of the capability inventory the panel renders. */
export interface CapabilityRow extends CapabilitySummary {
  readonly purpose: string
  readonly modified: string | null
  readonly lastChange: CapabilityHistoryEntry | null
  readonly commit: CommitFact | null
}

/** One capability's accepted spec, its structured requirements and its history. */
export interface CapabilityDetail extends CapabilityRow {
  readonly body: string
  readonly requirements: readonly Requirement[]
  readonly history: readonly CapabilityHistoryEntry[]
}

/** The accepted spec body of one capability, before its named CLI and history reads. */
export interface CapabilityHeader {
  readonly id: string
  readonly requirementCount: number
  readonly body: string
  readonly modified: string
  /** The file's `## Purpose` paragraph; the CLI overview fallback arrives later. */
  readonly purpose: string | null
}

/** The requirements, history and provenance an opened capability still needs. */
export interface CapabilityExtra {
  readonly purpose: string
  readonly requirements: readonly Requirement[]
  readonly history: readonly CapabilityHistoryEntry[]
  readonly commit: CommitFact | null
}

/** Shared current-version reads a capability route already holds. */
export interface CapabilityReadOptions extends WorkspaceReadOptions {
  readonly inventory?: readonly CapabilitySummary[] | Promise<readonly CapabilitySummary[]>
  readonly producers?:
    | ReadonlyMap<string, ArchiveProducer[]>
    | Promise<ReadonlyMap<string, ArchiveProducer[]>>
  /** The overview fallback for a spec without `## Purpose`; bounded by the caller. */
  readonly overview?: (id: string) => Promise<string>
}

/** The requested capability or change is not in the CLI's list for the workspace. */
export class UnreportedItemError extends Error {}

/** Validate a capability against the current inventory before any named read. */
export function assertReportedCapability(
  inventory: readonly CapabilitySummary[],
  id: string,
): CapabilitySummary {
  const capability = inventory.find((entry) => entry.id === id)
  if (capability === undefined) throw new UnreportedItemError(unreportedCapabilityMessage(id))
  return capability
}

/** The requested change is not in the CLI's list for this workspace. */
export function unreportedChangeMessage(name: string): string {
  return `The OpenSpec change "${name}" is not reported for this workspace.`
}

/** The requested archived change is not in the CLI's archived list for this workspace. */
export function unreportedArchivedChangeMessage(name: string): string {
  return `The archived OpenSpec change "${name}" is not reported for this workspace.`
}

/** The requested capability is not in the CLI's inventory for this workspace. */
export function unreportedCapabilityMessage(id: string): string {
  return `The OpenSpec capability "${id}" is not reported for this workspace.`
}

/** The CLI's structured requirement output is not the documented shape. */
export const REQUIREMENTS_MALFORMED_MESSAGE =
  '`openspec show --json` returned requirement data that could not be read.'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function causeOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** One read artifact: its body and ISO last-modified time. */
interface ReadArtifact {
  readonly body: string
  readonly modified: string
}

/** Read an optional artifact; a missing artifact is null, other errors are readable. */
async function readOptionalArtifact(root: string, path: string): Promise<ReadArtifact | null> {
  const actual = containedArtifact(root, path, artifactReadMessage)
  if (actual === null) return null
  const modified = isoMtime(actual, path, artifactReadMessage)
  if (modified === null) return null
  try {
    return { body: await readFile(actual, 'utf8'), modified }
  } catch (error) {
    if (isMissing(error)) return null
    throw new Error(artifactReadMessage(path, causeOf(error)))
  }
}

/** Read an artifact the directory walk just found; a failure is a real error. */
async function readRequiredArtifact(root: string, path: string): Promise<ReadArtifact> {
  const actual = containedArtifact(root, path, artifactReadMessage)
  const modified = actual === null ? null : isoMtime(actual, path, artifactReadMessage)
  if (actual === null || modified === null) {
    throw new Error(artifactReadMessage(path, 'the file is missing'))
  }
  try {
    return { body: await readFile(actual, 'utf8'), modified }
  } catch (error) {
    throw new Error(artifactReadMessage(path, causeOf(error)))
  }
}

/** Read a capability spec the CLI reported; a failure names the capability file. */
async function readRequiredCapability(root: string, path: string): Promise<ReadArtifact> {
  const actual = containedArtifact(root, path, capabilityReadMessage)
  const modified = actual === null ? null : isoMtime(actual, path, capabilityReadMessage)
  if (actual === null || modified === null) {
    throw new Error(capabilityReadMessage(path, 'the file is missing'))
  }
  try {
    return { body: await readFile(actual, 'utf8'), modified }
  } catch (error) {
    throw new Error(capabilityReadMessage(path, causeOf(error)))
  }
}

/** The workspace-relative address of a resolved artifact path. */
function workspaceRelative(workspace: string, path: string): string {
  // Resolve both sides: a short-name or junction workspace (the CI temp path is
  // often 8.3 while realpath gives the long name) would otherwise produce `..`.
  let base = workspace
  try {
    base = realpathSync.native(workspace)
  } catch {
    // An unresolvable workspace keeps the lexical base.
  }
  return relative(base, path).split(sep).join('/')
}

/** The directory one change's artifacts live in, contained under its family root. */
function changeDirectory(workspace: string, name: string, archived: boolean): string {
  const changes = resolve(workspace, 'openspec', 'changes')
  return containedItem(archived ? join(changes, 'archive') : changes, name)
}

/** Every markdown file under a change's `tasks/` directory, recursively, sorted. */
function nestedTaskFiles(root: string, directory: string): string[] {
  const files: string[] = []
  const pending = [join(directory, 'tasks')]
  while (pending.length > 0) {
    const current = pending.pop()
    if (current === undefined) continue
    let entries: Dirent[]
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch (error) {
      if (isMissing(error)) continue
      throw new Error(artifactReadMessage(current, causeOf(error)))
    }
    for (const entry of entries) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) pending.push(path)
      else if (entry.isFile() && entry.name.endsWith('.md') && artifactPresent(root, path)) {
        files.push(path)
      }
    }
  }
  return files.sort((left, right) => left.localeCompare(right))
}

/** The files the CLI counts for an active change, from `openspec status --change`. */
async function activeTaskPaths(workspace: string, name: string): Promise<string[]> {
  requireSafeCliName(name, 'change')
  const parsed = await runOpenSpecJson(
    workspace,
    ['status', '--change', name, '--json'],
    'status --change',
    planningRoot,
  )
  const paths: string[] = []
  const artifacts = isRecord(parsed.artifactPaths) ? parsed.artifactPaths : undefined
  const tasks = isRecord(artifacts?.tasks) ? artifacts.tasks : undefined
  if (Array.isArray(tasks?.existingOutputPaths)) {
    for (const entry of tasks.existingOutputPaths) {
      if (typeof entry === 'string' && entry.trim() !== '') paths.push(entry)
    }
  }
  return paths
}

/** The task file the local walk finds: `tasks.md` plus every nested Markdown file. */
function localTaskPaths(root: string, directory: string): string[] {
  const paths = nestedTaskFiles(root, directory)
  const tasksFile = join(directory, 'tasks.md')
  if (artifactPresent(root, tasksFile)) paths.unshift(tasksFile)
  return paths
}

/** The local task files with their own modification times; no body read. */
function localTaskFacts(
  root: string,
  directory: string,
): Array<{ readonly path: string; readonly modified: string }> {
  const facts: Array<{ path: string; modified: string }> = []
  for (const file of localTaskPaths(root, directory)) {
    const actual = containedArtifact(root, file, artifactReadMessage)
    const modified = actual === null ? null : isoMtime(actual, file, artifactReadMessage)
    if (actual !== null && modified !== null) facts.push({ path: actual, modified })
  }
  return facts
}

/** Read every task file the checklist must parse, active or archived. */
async function readTaskFiles(
  workspace: string,
  root: string,
  directory: string,
  name: string,
  archived: boolean,
  cliTasks: boolean,
): Promise<TaskFile[]> {
  let paths: string[]
  let statusFailure: unknown
  if (archived) {
    paths = localTaskPaths(root, directory)
  } else {
    try {
      paths = await activeTaskPaths(workspace, name)
    } catch (error) {
      // The status read is an optimization for custom schemas; the default and
      // nested artifacts under the change directory still answer without it.
      statusFailure = error
      paths = localTaskPaths(root, directory)
    }
  }
  // The CLI counts tasks for this change, but status could not name their file
  // and the local walk found none: an empty list would be a fabricated "no
  // tasks" that later reads reuse. Return the failure instead; only successes
  // reach the shared reads, so the next read asks the CLI again.
  if (statusFailure !== undefined && cliTasks && paths.length === 0) {
    throw statusFailure instanceof Error ? statusFailure : new Error(String(statusFailure))
  }
  const files: TaskFile[] = []
  for (const path of paths) {
    const actual = containedArtifact(root, path, artifactReadMessage)
    if (actual === null) continue
    const modified = isoMtime(actual, path, artifactReadMessage)
    if (modified === null) continue
    try {
      files.push({
        path: workspaceRelative(workspace, actual),
        body: await readFile(actual, 'utf8'),
        modified,
      })
    } catch (error) {
      if (isMissing(error)) continue
      throw new Error(artifactReadMessage(path, causeOf(error)))
    }
  }
  return files
}

/** One requirement the CLI reports, validated field by field. */
function parseRequirement(value: unknown): Requirement {
  if (
    !isRecord(value) ||
    typeof value.name !== 'string' ||
    typeof value.text !== 'string' ||
    !Array.isArray(value.scenarios)
  ) {
    throw new Error(REQUIREMENTS_MALFORMED_MESSAGE)
  }
  const scenarios = value.scenarios.map((scenario: unknown) => {
    if (
      !isRecord(scenario) ||
      typeof scenario.name !== 'string' ||
      typeof scenario.rawText !== 'string'
    ) {
      throw new Error(REQUIREMENTS_MALFORMED_MESSAGE)
    }
    return { name: scenario.name, rawText: scenario.rawText }
  })
  return { name: value.name, text: value.text, scenarios }
}

/** One structured requirement list the CLI reports. */
function parseRequirementList(value: unknown): Requirement[] {
  if (!Array.isArray(value)) throw new Error(REQUIREMENTS_MALFORMED_MESSAGE)
  return value.map(parseRequirement)
}

/** One rename pair the CLI reports. */
function parseRename(value: unknown): { from: string; to: string } {
  if (!isRecord(value) || typeof value.from !== 'string' || typeof value.to !== 'string') {
    throw new Error(REQUIREMENTS_MALFORMED_MESSAGE)
  }
  return { from: value.from, to: value.to }
}

function isOperation(value: unknown): value is DeltaOperation {
  return value === 'ADDED' || value === 'MODIFIED' || value === 'REMOVED' || value === 'RENAMED'
}

/**
 * The structured deltas of an active change, from the CLI.
 *
 * The CLI emits one entry per requirement; consecutive entries for the same
 * capability and operation join into one delta so the view renders one card per
 * section. Every `RENAMED` entry becomes its own pair.
 */
async function activeDeltas(workspace: string, name: string): Promise<Delta[]> {
  requireSafeCliName(name, 'change')
  const parsed = await runOpenSpecJson(
    workspace,
    ['show', name, '--json', '--type', 'change'],
    'show --type change',
  )
  if (!Array.isArray(parsed.deltas)) throw new Error(REQUIREMENTS_MALFORMED_MESSAGE)
  const deltas: Delta[] = []
  for (const entry of parsed.deltas) {
    if (!isRecord(entry) || typeof entry.spec !== 'string' || !isOperation(entry.operation)) {
      throw new Error(REQUIREMENTS_MALFORMED_MESSAGE)
    }
    if (entry.operation === 'RENAMED') {
      deltas.push({
        capability: entry.spec,
        operation: 'RENAMED',
        requirements: [],
        rename: parseRename(entry.rename),
      })
      continue
    }
    // The CLI's prose fallback emits description-only deltas when a change has
    // no delta sections; they still describe an operation, so keep them.
    const requirements =
      entry.requirements === undefined ? [] : parseRequirementList(entry.requirements)
    const last = deltas.at(-1)
    if (
      last !== undefined &&
      last.capability === entry.spec &&
      last.operation === entry.operation
    ) {
      requirements.unshift(...last.requirements)
      deltas[deltas.length - 1] = { ...last, requirements }
    } else {
      deltas.push({ capability: entry.spec, operation: entry.operation, requirements })
    }
  }
  return deltas
}

const DELTA_SECTION = /^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements\s*$/i
const REQUIREMENT_HEADING = /^`?###\s*Requirement:\s*(.+?)`?\s*$/i
// The CLI also accepts a bullet carrying the header, but only as a REMOVED
// entry name (the bullet form a removal list is often written in).
const BULLET_REQUIREMENT_HEADING = /^[-*+]\s+`?###\s*Requirement:\s*(.+?)`?\s*$/i
const ANY_HEADING = /^#{1,6}\s/
const RENAME_FROM = /^\s*[-*+]?\s*FROM:\s*`?###\s*Requirement:\s*(.+?)`?\s*$/i
const RENAME_TO = /^\s*[-*+]?\s*TO:\s*`?###\s*Requirement:\s*(.+?)`?\s*$/i

/**
 * Parse one archived delta spec file, line by line.
 *
 * The sections and headers are the delta grammar the CLI itself accepts; text
 * is preserved verbatim. A file with no delta section yields nothing, so the
 * view falls back to the raw Markdown body it already carries.
 * @param capability - the capability the delta file belongs to.
 * @param body - the delta spec Markdown.
 */
export function parseArchivedDeltas(capability: string, body: string): Delta[] {
  const lines = body
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
  const deltas: Delta[] = []
  let operation: DeltaOperation | undefined
  let requirements: Requirement[] | undefined
  let requirement:
    | {
        readonly name: string
        readonly text: string[]
        readonly scenarios: { name: string; rawText: string }[]
      }
    | undefined
  let scenario: { readonly name: string; readonly rawText: string[] } | undefined
  let renameFrom: string | undefined
  let fence: { readonly char: string; readonly length: number } | undefined

  const flushScenario = (): void => {
    if (scenario === undefined || requirement === undefined) return
    requirement.scenarios.push({
      name: scenario.name,
      rawText: scenario.rawText.join('\n').trim(),
    })
    scenario = undefined
  }
  const flushRequirement = (): void => {
    flushScenario()
    if (requirement === undefined || requirements === undefined) return
    requirements.push({
      name: requirement.name,
      text: requirement.text.join('\n').trim(),
      scenarios: requirement.scenarios,
    })
    requirement = undefined
  }

  const append = (line: string): void => {
    if (requirement === undefined || operation === 'RENAMED') return
    if (scenario !== undefined) scenario.rawText.push(line)
    else requirement.text.push(line)
  }

  for (const line of lines) {
    const trimmed = line.trim()
    const fenceStart = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fence === undefined) {
      if (fenceStart !== null) {
        const run = fenceStart[1] ?? '```'
        fence = { char: run.slice(0, 1), length: run.length }
        append(line)
        continue
      }
    } else {
      // A shorter run inside the block (a nested example fence) never closes
      // it; only a same-character run at least as long as the opener does.
      const closer = /^\s*(`{3,}|~{3,})\s*$/.exec(line)
      if (
        closer !== null &&
        (closer[1] ?? '').slice(0, 1) === fence.char &&
        (closer[1] ?? '').length >= fence.length
      ) {
        fence = undefined
        append(line)
        continue
      }
      append(line)
      continue
    }
    const sectionMatch = DELTA_SECTION.exec(trimmed)
    if (sectionMatch !== null) {
      flushRequirement()
      operation = (sectionMatch[1] ?? '').toUpperCase() as DeltaOperation
      requirements = []
      renameFrom = undefined
      if (operation !== 'RENAMED') deltas.push({ capability, operation, requirements })
      continue
    }
    if (/^#{1,2}\s+/.test(trimmed)) {
      // Any other level-1/2 heading ends the delta section; requirements after
      // it are not part of the preceding operation.
      flushRequirement()
      operation = undefined
      requirements = undefined
      renameFrom = undefined
      continue
    }
    if (operation === 'RENAMED') {
      const to = RENAME_TO.exec(line)
      if (to !== null) {
        if (renameFrom !== undefined) {
          deltas.push({
            capability,
            operation: 'RENAMED',
            requirements: [],
            rename: { from: renameFrom, to: (to[1] ?? '').trim() },
          })
        }
        renameFrom = undefined
        continue
      }
      const from = RENAME_FROM.exec(line)
      if (from !== null) renameFrom = (from[1] ?? '').trim()
      continue
    }
    if (requirements === undefined) continue
    const requirementMatch =
      REQUIREMENT_HEADING.exec(trimmed) ??
      (operation === 'REMOVED' ? BULLET_REQUIREMENT_HEADING.exec(trimmed) : null)
    if (requirementMatch !== null) {
      flushRequirement()
      requirement = { name: (requirementMatch[1] ?? '').trim(), text: [], scenarios: [] }
      continue
    }
    const headingMatch = /^####\s+(.*)$/.exec(trimmed)
    if (headingMatch !== null && requirement !== undefined) {
      // The CLI treats every level-4 child of a requirement as a scenario;
      // keeping its body here preserves the same content.
      flushScenario()
      const title = (headingMatch[1] ?? '').trim()
      scenario = { name: title.replace(/^Scenario:\s*/i, ''), rawText: [] }
      continue
    }
    // A stray `###` divider and level-5/6 headings are verbatim body text.
    if (ANY_HEADING.test(trimmed)) {
      append(line)
      continue
    }
    if (requirement === undefined) continue
    append(line)
  }
  flushRequirement()
  return deltas
}

/** One archived change's delta specs, parsed into deltas and raw bodies. */
function archivedDeltas(
  files: readonly { readonly capability: string; readonly file: string }[],
  bodies: ReadonlyMap<string, string>,
): Delta[] {
  const deltas: Delta[] = []
  for (const spec of files) {
    const body = bodies.get(spec.capability)
    if (body === undefined) continue
    deltas.push(...parseArchivedDeltas(spec.capability, body))
  }
  return deltas
}

/** Join archived producers with the CLI row counts and the batched commit facts. */
function historyEntries(
  producers: readonly ArchiveProducer[],
  archivedRows: ReadonlyMap<string, WorkspaceChangeRow>,
  git: readonly GitLogEntry[] | null,
): CapabilityHistoryEntry[] {
  const entries: CapabilityHistoryEntry[] = []
  for (const producer of producers) {
    const row = archivedRows.get(producer.name)
    if (row === undefined) continue
    entries.push({
      name: producer.name,
      date: producer.date ?? '',
      completedTasks: row.completedTasks,
      totalTasks: row.totalTasks,
      commit: commitFor(git, `openspec/changes/archive/${producer.name}`),
    })
  }
  return entries
}

/** One change's validated location under the confirmed OpenSpec root. */
interface ChangeLocation {
  readonly row: WorkspaceChangeRow
  readonly root: string
  readonly directory: string
  readonly specFiles: readonly DeltaSpecFile[]
}

/**
 * Validate the CLI membership of the requested family, then the change's
 * directory containment. Every named CLI call and file read starts after both.
 */
async function changeLocation(
  workspace: string,
  name: string,
  archived: boolean,
  options: WorkspaceReadOptions,
): Promise<ChangeLocation> {
  const rows = await (options.rows ?? readWorkspaceChangeRows(workspace))
  const family = archived ? rows.archived : rows.changes
  const row = family.find((change) => change.name === name)
  if (row === undefined) {
    throw new UnreportedItemError(
      archived ? unreportedArchivedChangeMessage(name) : unreportedChangeMessage(name),
    )
  }
  const root = canonicalRoot(workspace)
  const directory = changeDirectory(workspace, name, archived)
  if (containedArtifact(root, directory, artifactReadMessage) === null) {
    throw new Error(artifactReadMessage(directory, 'the change directory is missing'))
  }
  return { row, root, directory, specFiles: deltaSpecFiles(root, directory) }
}

/** The artifact kinds in the order a fresh detail opens, matching the client. */
const ARTIFACT_ORDER: readonly ChangeArtifactKind[] = ['proposal', 'design', 'specs', 'tasks']

/** The artifact facts the header can state without reading a body. */
function presenceOf(
  root: string,
  directory: string,
  specFiles: readonly DeltaSpecFile[],
): ChangePresence {
  return {
    proposal: artifactPresent(root, join(directory, 'proposal.md')),
    design: artifactPresent(root, join(directory, 'design.md')),
    tasks: artifactPresent(root, join(directory, 'tasks.md')),
    specs: specFiles.length,
  }
}

/** The artifact a fresh detail opens: the first one the change carries. */
function initialArtifactOf(presence: ChangePresence): ChangeArtifactKind {
  for (const kind of ARTIFACT_ORDER) {
    if (kind === 'specs') {
      if (presence.specs > 0) return kind
    } else if (presence[kind]) return kind
  }
  return 'tasks'
}

/** The times of the three fixed artifact files, without reading their bodies. */
function artifactTimes(root: string, directory: string): string[] {
  const times: string[] = []
  for (const name of ['proposal.md', 'design.md', 'tasks.md']) {
    const path = join(directory, name)
    const actual = containedArtifact(root, path, artifactReadMessage)
    const modified = actual === null ? null : isoMtime(actual, path, artifactReadMessage)
    if (modified !== null) times.push(modified)
  }
  return times
}

/** One artifact body read, with the delta files it implied. */
interface ChangeArtifacts {
  readonly artifacts: WorkspaceChangeDetail['artifacts']
  readonly specs: DeltaSpec[]
  readonly deltas?: Delta[]
}

/**
 * Read the selected artifact body, or every artifact body for the full read.
 * A deferred artifact stays null and is read by the bodies read instead.
 */
async function readChangeArtifacts(
  root: string,
  directory: string,
  specFiles: readonly DeltaSpecFile[],
  selected: ChangeArtifactKind | 'all',
  archived: boolean,
): Promise<ChangeArtifacts> {
  const wanted = (kind: ChangeArtifactKind): boolean => selected === 'all' || selected === kind
  const [proposal, design, tasks] = await Promise.all([
    wanted('proposal') ? readOptionalArtifact(root, join(directory, 'proposal.md')) : null,
    wanted('design') ? readOptionalArtifact(root, join(directory, 'design.md')) : null,
    wanted('tasks') ? readOptionalArtifact(root, join(directory, 'tasks.md')) : null,
  ])
  const specs = wanted('specs')
    ? await Promise.all(
        specFiles.map(async ({ capability, file }) => ({
          capability,
          ...(await readRequiredArtifact(root, file)),
        })),
      )
    : []
  const deltas =
    archived && wanted('specs')
      ? archivedDeltas(specFiles, new Map(specs.map((spec) => [spec.capability, spec.body])))
      : undefined
  return {
    artifacts: {
      proposal: proposal?.body ?? null,
      design: design?.body ?? null,
      tasks: tasks?.body ?? null,
    },
    specs,
    ...(deltas === undefined ? {} : { deltas }),
  }
}

/**
 * Read one change's header and one artifact body.
 *
 * No `show`, `status` or Git read runs here, so the requested artifact renders
 * as soon as its own file facts are ready; every other body is deferred to the
 * bodies read. Task-file discovery and structured active deltas are named reads
 * of their own. Archived deltas parse from the bodies this read already holds
 * when the Specs artifact is the requested one.
 * @param workspace - absolute session working directory.
 * @param name - a change name the CLI reports for the matching family.
 * @param archived - resolve the name against the archived list only.
 * @param options - the current CLI membership read, plus the requested artifact.
 * @throws a readable error when the change is unreported, escapes the root, or an artifact is unreadable.
 */
async function readChangeHeader(
  workspace: string,
  name: string,
  archived: boolean,
  options: WorkspaceReadOptions & { readonly artifact?: ChangeArtifactKind | 'auto' },
  allBodies: boolean,
): Promise<WorkspaceChangeHeader> {
  const { row, root, directory, specFiles } = await changeLocation(
    workspace,
    name,
    archived,
    options,
  )
  const presence = presenceOf(root, directory, specFiles)
  const taskFacts = localTaskFacts(root, directory)
  const requested = options.artifact
  const first =
    requested === undefined || requested === 'auto' ? initialArtifactOf(presence) : requested
  const loaded = await readChangeArtifacts(
    root,
    directory,
    specFiles,
    allBodies ? 'all' : first,
    archived,
  )
  const review = archived ? undefined : await options.reviewOf?.(workspace, name, false)
  const delivery: DeliveryFact = archived
    ? { mode: 'legacy' }
    : await readDeliveryFact(workspace, name)
  return {
    name: row.name,
    status: row.status,
    phase: changePhase({ ...row, archived, reviewState: review?.canonical.state, delivery }),
    completedTasks: row.completedTasks,
    totalTasks: row.totalTasks,
    archived,
    archivedAt: archived ? archivedDate(name) : null,
    summary: proposalSummary(loaded.artifacts.proposal),
    modified: newestModified([
      ...artifactTimes(root, directory),
      ...specFiles.map((spec) => isoMtime(spec.file, spec.file, artifactReadMessage) ?? ''),
      ...taskFacts.map((fact) => fact.modified),
    ]),
    presence,
    delivery,
    artifacts: loaded.artifacts,
    specs: loaded.specs,
    initial: first,
    taskFilePaths: taskFacts.map((fact) => workspaceRelative(workspace, fact.path)),
    ...(loaded.deltas === undefined ? {} : { deltas: loaded.deltas }),
    ...(review === undefined ? {} : { review }),
  }
}

/**
 * Read one change's header and the requested artifact body.
 * @param options.artifact - the artifact the open view starts on; absent reads
 *   every body (an older client), and `auto` picks the first present artifact.
 */
export function readWorkspaceChangeHeader(
  workspace: string,
  name: string,
  archived = false,
  options: WorkspaceReadOptions & { readonly artifact?: ChangeArtifactKind | 'auto' } = {},
): Promise<WorkspaceChangeHeader> {
  return readChangeHeader(workspace, name, archived, options, options.artifact === undefined)
}

/**
 * Read the artifact bodies the header deferred: the other artifacts, the delta
 * spec files, the archived deltas parsed from them and the summary.
 */
export async function readWorkspaceChangeBodies(
  workspace: string,
  name: string,
  archived = false,
  options: WorkspaceReadOptions = {},
): Promise<WorkspaceChangeBodies> {
  const { root, directory, specFiles } = await changeLocation(workspace, name, archived, options)
  const loaded = await readChangeArtifacts(root, directory, specFiles, 'all', archived)
  return {
    artifacts: loaded.artifacts,
    specs: loaded.specs,
    summary: proposalSummary(loaded.artifacts.proposal),
    taskFilePaths: localTaskFacts(root, directory).map((fact) =>
      workspaceRelative(workspace, fact.path),
    ),
    ...(loaded.deltas === undefined ? {} : { deltas: loaded.deltas }),
  }
}

/**
 * Read the structured deltas of one change: the CLI's `show` for an active
 * change, or the archived delta files parsed locally.
 */
export async function readWorkspaceChangeDeltas(
  workspace: string,
  name: string,
  archived = false,
  options: WorkspaceReadOptions = {},
): Promise<Delta[]> {
  const { root, directory, specFiles } = await changeLocation(workspace, name, archived, options)
  if (!archived) {
    // A change without a proposal is a scaffold; the CLI has no deltas to show.
    const proposal = await readOptionalArtifact(root, join(directory, 'proposal.md'))
    return proposal === null ? [] : activeDeltas(workspace, name)
  }
  const loaded = await Promise.all(
    specFiles.map(async ({ capability, file }) => ({
      capability,
      ...(await readRequiredArtifact(root, file)),
    })),
  )
  return archivedDeltas(specFiles, new Map(loaded.map((spec) => [spec.capability, spec.body])))
}

/** Read the task files with their own modification times. */
export async function readWorkspaceChangeTasks(
  workspace: string,
  name: string,
  archived = false,
  options: WorkspaceReadOptions = {},
): Promise<TaskFile[]> {
  const { root, directory, row } = await changeLocation(workspace, name, archived, options)
  return readTaskFiles(workspace, root, directory, name, archived, row.totalTasks > 0)
}

/** Read one change's commit fact; membership and containment are checked first. */
export async function readWorkspaceChangeCommit(
  workspace: string,
  name: string,
  archived = false,
  options: WorkspaceReadOptions = {},
): Promise<CommitFact | null> {
  await changeLocation(workspace, name, archived, options)
  const path = archived ? `openspec/changes/archive/${name}` : `openspec/changes/${name}`
  const git = await readGitLog(workspace, [path])
  return commitFor(git, path)
}

/**
 * Read the parts an opened change still needs: structured deltas, task files
 * and the commit fact. Each is independent and starts together.
 * @param workspace - absolute session working directory.
 * @param name - a change name the CLI reports for the matching family.
 * @param archived - resolve the name against the archived list only.
 * @param options - the current CLI membership read to share with the list route.
 */
export async function readWorkspaceChangeExtra(
  workspace: string,
  name: string,
  archived = false,
  options: WorkspaceReadOptions = {},
): Promise<WorkspaceChangeExtra> {
  const [deltas, taskFiles, commit] = await Promise.all([
    readWorkspaceChangeDeltas(workspace, name, archived, options),
    readWorkspaceChangeTasks(workspace, name, archived, options),
    readWorkspaceChangeCommit(workspace, name, archived, options),
  ])
  return { commit, deltas, taskFiles }
}

/**
 * Read one change's artifact bodies, deltas, task files and progress.
 * @param workspace - absolute session working directory.
 * @param name - a change name the CLI reports for the matching family.
 * @param archived - resolve the name against the archived list only.
 * @param options - the current CLI membership read to share with the list route.
 * @throws a readable error when the change is unreported, escapes the root, or an artifact is unreadable.
 */
export async function readWorkspaceChange(
  workspace: string,
  name: string,
  archived = false,
  options: WorkspaceReadOptions = {},
): Promise<WorkspaceChangeDetail> {
  const rows = options.rows ?? readWorkspaceChangeRows(workspace)
  const [header, extra] = await Promise.all([
    readChangeHeader(workspace, name, archived, { rows }, true),
    readWorkspaceChangeExtra(workspace, name, archived, { rows }),
  ])
  return { ...header, taskFiles: extra.taskFiles, commit: extra.commit, deltas: extra.deltas }
}

/** Run at most `max` reads at once; the rest wait their turn. */
export function limitConcurrency(max: number): <T>(run: () => Promise<T>) => Promise<T> {
  let active = 0
  const waiting: Array<() => void> = []
  return async (run) => {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve))
    active += 1
    try {
      return await run()
    } finally {
      active -= 1
      waiting.shift()?.()
    }
  }
}

/** The capability rows for the Specs segment, with purpose and provenance. */
async function capabilityRows(
  workspace: string,
  options: CapabilityReadOptions = {},
): Promise<CapabilityRow[]> {
  const inventory = options.inventory ?? listWorkspaceCapabilities(workspace)
  const [capabilities, changes, producers] = await Promise.all([
    inventory,
    options.rows ?? readWorkspaceChangeRows(workspace),
    options.producers ?? Promise.resolve().then(() => scanArchiveProducers(workspace)),
  ])
  const archivedRows = new Map(changes.archived.map((row) => [row.name, row]))
  const git = await readGitLog(workspace, ['openspec/specs', 'openspec/changes/archive'])
  const root = canonicalRoot(workspace)
  const overview = options.overview ?? ((id: string) => readCapabilityOverview(workspace, id))
  const bound = limitConcurrency(4)
  const rows = await Promise.all(
    capabilities.map(async (capability): Promise<CapabilityRow> => {
      const file = join(specsRoot(workspace), capability.id, 'spec.md')
      const actual = containedArtifact(root, file, capabilityReadMessage)
      let body = ''
      let modified: string | null = null
      if (actual !== null) {
        modified = isoMtime(actual, file, capabilityReadMessage)
        if (modified !== null) {
          try {
            body = await readFile(actual, 'utf8')
          } catch (error) {
            if (!isMissing(error)) throw new Error(capabilityReadMessage(file, causeOf(error)))
            modified = null
          }
        }
      }
      const history = historyEntries(producers.get(capability.id) ?? [], archivedRows, git)
      return {
        id: capability.id,
        requirementCount: capability.requirementCount,
        // A failed fallback must fail the response: an empty purpose stored as a
        // success would hide the cause and never be retried.
        purpose: purposeSection(body) ?? (await bound(() => overview(capability.id))),
        modified,
        lastChange: history[0] ?? null,
        // The accepted spec FILE, not a newer neighbouring file in its directory.
        commit: commitFor(git, `openspec/specs/${capability.id}/spec.md`),
      }
    }),
  )
  return rows
}

/** The accepted spec's own version stamp, for caching its CLI overview fallback. */
export function capabilitySpecVersion(workspace: string, id: string): string {
  const root = canonicalRoot(workspace)
  const file = join(containedItem(specsRoot(workspace), id), 'spec.md')
  const actual = containedArtifact(root, file, capabilityReadMessage)
  if (actual === null) return 'missing'
  return isoMtime(actual, file, capabilityReadMessage) ?? 'missing'
}

/**
 * The CLI's normalized overview for a capability.
 *
 * A failed fallback throws so it is never retained as a successful empty body;
 * the inventory row still renders, and the next verification retries the read.
 */
export async function readCapabilityOverview(workspace: string, id: string): Promise<string> {
  requireSafeCliName(id, 'capability')
  const parsed = await runOpenSpecJson(
    workspace,
    ['show', id, '--json', '--type', 'spec'],
    'show --type spec',
  )
  return typeof parsed.overview === 'string' ? parsed.overview.replace(/\s+/g, ' ').trim() : ''
}

/**
 * List the capability inventory with purpose, last modification and provenance.
 * @param workspace - absolute session working directory.
 * @param options - current-version inventory, membership and producer reads to
 *   share with the other routes; the overview fallback is bounded here.
 * @throws a readable error for a missing CLI, no local root, a timeout, or malformed output.
 */
export async function listWorkspaceCapabilityRows(
  workspace: string,
  options: CapabilityReadOptions = {},
): Promise<CapabilityRow[]> {
  return capabilityRows(workspace, options)
}

/** Validate a capability against the current inventory and read its spec body. */
async function capabilityLocation(
  workspace: string,
  id: string,
  options: CapabilityReadOptions,
): Promise<{ capability: CapabilitySummary; artifact: ReadArtifact }> {
  const inventory = await (options.inventory ?? listWorkspaceCapabilities(workspace))
  const capability = inventory.find((entry) => entry.id === id)
  if (capability === undefined) throw new UnreportedItemError(unreportedCapabilityMessage(id))
  requireSafeCliName(id, 'capability')
  const root = canonicalRoot(workspace)
  const file = join(containedItem(specsRoot(workspace), id), 'spec.md')
  // The containment check passes before any named CLI call.
  const artifact = await readRequiredCapability(root, file)
  return { capability, artifact }
}

/**
 * Read one capability's accepted spec body before its requirements and history.
 * @param workspace - absolute session working directory.
 * @param id - a capability id the CLI reports for this workspace.
 * @param options - the current-version inventory read to share.
 * @throws a readable error when the capability is unreported, escapes the root, or its file is unreadable.
 */
export async function readWorkspaceCapabilityHeader(
  workspace: string,
  id: string,
  options: CapabilityReadOptions = {},
): Promise<CapabilityHeader> {
  const { capability, artifact } = await capabilityLocation(workspace, id, options)
  return {
    id: capability.id,
    requirementCount: capability.requirementCount,
    body: artifact.body,
    modified: artifact.modified,
    purpose: purposeSection(artifact.body),
  }
}

/**
 * Read the requirements, history and provenance of one capability.
 * @param workspace - absolute session working directory.
 * @param id - a capability id the CLI reports for this workspace.
 * @param options - the current-version inventory, membership and producer reads to share.
 * @throws a readable error when the capability is unreported or escapes the root.
 */
export async function readWorkspaceCapabilityExtra(
  workspace: string,
  id: string,
  options: CapabilityReadOptions = {},
): Promise<CapabilityExtra> {
  const { artifact } = await capabilityLocation(workspace, id, options)
  const showRead = runOpenSpecJson(
    workspace,
    ['show', id, '--json', '--type', 'spec'],
    'show --type spec',
  )
  const changesRead = options.rows ?? readWorkspaceChangeRows(workspace)
  const producersRead =
    options.producers === undefined
      ? Promise.resolve().then(() => scanArchiveProducers(workspace).get(id) ?? [])
      : Promise.resolve(options.producers).then((producers) => producers.get(id) ?? [])
  const specFile = `openspec/specs/${id}/spec.md`
  const gitRead = producersRead.then((producers) =>
    readGitLog(workspace, [
      specFile,
      ...producers.map((producer) => `openspec/changes/archive/${producer.name}`),
    ]),
  )
  const [parsed, changes, producers, git] = await Promise.all([
    showRead,
    changesRead,
    producersRead,
    gitRead,
  ])
  const requirements = parseRequirementList(parsed.requirements)
  const overview = typeof parsed.overview === 'string' ? parsed.overview : null
  const archivedRows = new Map(changes.archived.map((row) => [row.name, row]))
  const history = historyEntries(producers, archivedRows, git)
  return {
    purpose:
      purposeSection(artifact.body) ??
      (overview === null ? '' : overview.replace(/\s+/g, ' ').trim()),
    requirements,
    history,
    commit: commitFor(git, specFile),
  }
}

/**
 * Read one capability's accepted spec, structured requirements and history.
 * @param workspace - absolute session working directory.
 * @param id - a capability id the CLI reports for this workspace.
 * @param options - the current-version inventory, membership and producer reads to share.
 * @throws a readable error when the capability is unreported, escapes the root, or an artifact is unreadable.
 */
export async function readWorkspaceCapability(
  workspace: string,
  id: string,
  options: CapabilityReadOptions = {},
): Promise<CapabilityDetail> {
  const inventory = options.inventory ?? listWorkspaceCapabilities(workspace)
  const [header, extra] = await Promise.all([
    readWorkspaceCapabilityHeader(workspace, id, { ...options, inventory }),
    readWorkspaceCapabilityExtra(workspace, id, { ...options, inventory }),
  ])
  return {
    id: header.id,
    requirementCount: header.requirementCount,
    body: header.body,
    modified: header.modified,
    purpose: extra.purpose,
    requirements: extra.requirements,
    history: extra.history,
    lastChange: extra.history[0] ?? null,
    commit: extra.commit,
  }
}
