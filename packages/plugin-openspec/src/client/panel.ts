/**
 * OpenSpec panel data: the one canonical address per view, the additive wire
 * shapes the Host routes return, defensive decoders, and the read-only requests
 * the right-sidebar tab makes. No React here; the tab body lives in index.tsx.
 */

import type { RelativeTimeUnit } from '@deepseek-ai/dsh-client-ui-primitives'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import type { DeliveryFact } from '../host/delivery-record.ts'
import type {
  CallableReviewer,
  CanonicalAdmission,
  EffectiveReviewState,
  SessionReviewOverlay,
} from '../host/review-admission.ts'
import type { ReviewerSettingsView } from '../host/reviewers.ts'

/** Document-relative Host route for the change list (active rows + archive). */
export const CHANGES_PATH = 'api/plugins/dsh-studio-openspec/changes'

/** Read-only rulebook shown on the plugin's settings page. */
export const RULES_PATH = 'api/plugins/dsh-studio-openspec/rules'

/** Document-relative Host route for one change's artifacts and progress. */
export const CHANGE_PATH = 'api/plugins/dsh-studio-openspec/change'

/** Document-relative Host route for the capability inventory and one spec. */
export const SPECS_PATH = 'api/plugins/dsh-studio-openspec/specs'

/**
 * Document-relative Host route that archives one completed change. The click
 * that calls it is the authorization; the route runs the CLI after the engine's
 * archive gate, if the engine is installed.
 */
export const ARCHIVE_PATH = 'api/plugins/dsh-studio-openspec/archive'

/** Tab-type registry identity; also the key the body slot registers under. */
export const OPENSPEC_ID = '@dsh-studio/plugin-openspec/panel'

/** Tab kind the panel claims. */
export const OPENSPEC_KIND = 'openspec'

/** The Start card, the panel list, and the command open this page address. */
export const ROOT_ADDRESS = 'sidebar://openspec'

/** The root's Specs segment as a restorable resource address. */
export const SPECS_ADDRESS = 'dsh-resource://openspec/specs'

/** Composer draft for exploring a change; the user sends it. */
export const EXPLORE_DRAFT = '/openspec-explore '

/** Composer draft for starting a proposal; the user sends it. */
export const PROPOSE_DRAFT = '/openspec-propose '

/** The one draft the change view writes; never submitted by the panel. */
export function applyDraft(name: string): string {
  return `/openspec-apply-change ${name}`
}

/** The repair a card status offers; a click only fills a draft. */
export type RepairAction = 'finish-planning' | 'repair-findings'

/** The composer draft for one status action; the user sends it. */
export function repairDraft(action: RepairAction, name: string): string {
  switch (action) {
    case 'finish-planning':
      return `Finish the plan for the OpenSpec change ${name}: complete its design, delta specs and tasks so it is ready to apply.`
    case 'repair-findings':
      return `Repair the blocking spec-review findings for ${name} and re-run the independent spec review with the same reviewer.`
  }
}

/** Artifact kinds already present in a change, beside its progress. */
export interface ChangePresence {
  readonly proposal: boolean
  readonly design: boolean
  readonly tasks: boolean
  readonly specs: number
}

/** Derived change status the redesigned cards render. */
export type Phase = 'planning' | 'ready-to-apply' | 'applying' | 'complete' | 'archived'

/** Legacy CLI status retained for compatibility with older clients. */
export type CliStatus = 'no-tasks' | 'complete' | 'in-progress'

/** Read-only git fact attached to a row or detail when git is available. */
export interface CommitFact {
  readonly short: string
  readonly at: string
  readonly subject: string
  /** The commit's page on the origin remote; absent when the host has none. */
  readonly url?: string
}

/** One row of the change-list route; every post-redesign field is optional. */
export interface ChangeRow {
  readonly name: string
  readonly completedTasks: number
  readonly totalTasks: number
  readonly status: string
  readonly presence: ChangePresence
  readonly phase?: Phase
  readonly archived?: boolean
  readonly archivedAt?: string | null
  readonly summary?: string | null
  /** The whole proposal `Why` section, used by the card's hover/expand view. */
  readonly why?: string | null
  /** Requirement headings across the change's delta spec files. */
  readonly requirementCount?: number
  /** Delta capability ids the row's spec files cover; absent on an older host. */
  readonly deltaCapabilities?: readonly string[]
  readonly modified?: string | null
  readonly commit?: CommitFact | null
  readonly review?: ReviewView
  readonly delivery?: DeliveryFact
}

/** Admission facts the Host joins onto active changes for this session. */
export interface ReviewView {
  readonly canonical: CanonicalAdmission
  readonly overlay?: SessionReviewOverlay
  readonly effective: EffectiveReviewState
  readonly callableReviewer: CallableReviewer | null
  readonly sessionAvailable: boolean
  readonly hostAvailable: boolean
}

/** One session's life-line snapshot from the existing changes route. */
export interface LifeLineSession {
  readonly specFlow: boolean
  readonly mode?: 'explore' | 'plan'
  readonly binding?: {
    readonly change?: string
    readonly pendingNewChange: boolean
    readonly role: string
  }
  readonly archivedChange?: string
  readonly archived: boolean
  readonly change?: ChangeRow
  readonly integration?: CanonicalAdmission
  readonly delivery?: DeliveryFact
}

export interface LifeLineResponse {
  readonly session: LifeLineSession
  readonly workspace?: string
  readonly version?: number
}

/** Totals for the root header, carried by the first change-list response. */
export interface WorkspaceCounts {
  readonly active: number
  readonly archived: number
  readonly capabilities: number
}

/** A segment total the fast Changes response has not read yet. */
export type TotalsSegment = 'archive' | 'specs'

/** The additive change-list response; older hosts return only `changes`. */
export interface ChangeListResponse {
  readonly changes: readonly ChangeRow[]
  readonly archived: readonly ChangeRow[]
  readonly counts: WorkspaceCounts
  /** Segments whose total is not known yet; absent means every total is known. */
  readonly pending?: readonly TotalsSegment[]
  /** The Host-issued identity of the confirmed workspace. */
  readonly workspace?: string
  /** The workspace data version this response describes. */
  readonly version?: number
  /** Observational private-runtime state; absent on older hosts. */
  readonly runtime?: RuntimeStatusInfo
  /** Effective official workflow-skill availability. */
  readonly workflows?: WorkflowAvailabilityInfo
}

export type RuntimePhaseInfo =
  | 'starting'
  | 'installing'
  | 'updating'
  | 'ready'
  | 'unavailable'
  | 'unsupported'
  | 'configuration-error'

export interface RuntimeStatusInfo {
  readonly phase: RuntimePhaseInfo
  readonly selection?: {
    readonly executable: string
    readonly version: string
    readonly source: 'managed' | 'external'
    readonly generation: number
  }
  readonly cacheDir?: string
  readonly autoInstall: boolean
  readonly updateIntervalHours: number
  readonly lastAttempt?: string
  readonly lastError?: string
  readonly exposure: 'active' | 'inactive' | 'external' | 'error'
  readonly exposureError?: string
}

export interface WorkflowObservationInfo {
  readonly state: 'available' | 'missing' | 'overridden' | 'unknown'
  readonly skill: string
  readonly source?: string
  readonly provider?: string
}

export interface WorkflowAvailabilityInfo {
  readonly complete: boolean
  readonly workflows: {
    readonly explore: WorkflowObservationInfo
    readonly propose: WorkflowObservationInfo
    readonly applyChange: WorkflowObservationInfo
  }
}

export interface RulebookRuntimeInfo {
  readonly phase: RuntimePhaseInfo
  readonly selection: NonNullable<RuntimeStatusInfo['selection']> | null
  readonly autoInstall: boolean
  readonly updateIntervalHours: number
  readonly cacheDir: string | null
  readonly exposure: RuntimeStatusInfo['exposure']
  readonly lastError: string | null
}

export interface RulebookWorkflowInfo {
  readonly id: 'explore' | 'propose' | 'update' | 'apply' | 'archive'
  readonly label: string
  readonly skill: string
  readonly draft: string | null
  readonly custom: boolean
  readonly instructions: string
  readonly notes: readonly string[]
}

export interface OpenSpecRulebookInfo {
  readonly runtime: RulebookRuntimeInfo | null
  readonly workflows: readonly RulebookWorkflowInfo[]
  readonly reviewers?: ReviewerSettingsView
}

/** The totals read: the counts a family's own read resolved. */
export interface CountsResponse {
  /** Only the fields this read resolved; a family fails alone. */
  readonly counts: Partial<WorkspaceCounts>
  readonly pending: readonly TotalsSegment[]
  readonly workspace?: string
  readonly version?: number
}

/** One delta spec body as the legacy change route returns it. */
export interface DeltaSpec {
  readonly capability: string
  readonly body: string
  readonly modified: string
}

/** One structured requirement from the CLI's `show --json` output. */
export interface Requirement {
  readonly name: string
  readonly text: string
  readonly scenarios: readonly RequirementScenario[]
}

/** One scenario: its name and the WHEN/THEN bullet lines verbatim. */
export interface RequirementScenario {
  readonly name: string
  readonly rawText: string
}

/** The operation a delta spec applies to its capability spec. */
export type DeltaOperation = 'ADDED' | 'MODIFIED' | 'REMOVED' | 'RENAMED'

/** One capability delta inside a change. */
export interface Delta {
  readonly capability: string
  readonly operation: DeltaOperation
  readonly requirements: readonly Requirement[]
  readonly rename?: { readonly from: string; readonly to: string }
}

/** One archived change that produced an accepted capability. */
export interface HistoryEntry {
  readonly name: string
  readonly date: string
  readonly completedTasks: number
  readonly totalTasks: number
  readonly commit: CommitFact | null
}

/** One task file the checklist parses, workspace-relative POSIX path. */
export interface TaskFile {
  readonly path: string
  readonly body: string
  /** The file's own ISO modification time; absent on an older host. */
  readonly modified?: string
}

/** One change's artifact bodies, delta specs, and progress. */
export interface ChangeDetail {
  readonly name: string
  readonly status: string
  readonly completedTasks: number
  readonly totalTasks: number
  readonly artifacts: {
    readonly proposal: string | null
    readonly design: string | null
    readonly tasks: string | null
  }
  readonly specs: readonly DeltaSpec[]
  readonly modified: string | null
  readonly presence?: ChangePresence
  readonly phase?: Phase
  readonly archived?: boolean
  readonly archivedAt?: string | null
  readonly summary?: string | null
  readonly commit?: CommitFact | null
  readonly deltas?: readonly Delta[]
  readonly taskFiles?: readonly TaskFile[]
  /** Task files the local walk found; their bodies may still be deferred. */
  readonly taskFilePaths?: readonly string[]
  /** The artifact the first response already carries. */
  readonly initial?: ArtifactKind
  /** Reads the fast part still waits for; absent means the view is complete. */
  readonly pending?: readonly string[]
  readonly workspace?: string
  readonly version?: number
  readonly review?: ReviewView
  readonly delivery?: DeliveryFact
}

/** The fast change response: the header and artifacts, with the rest pending. */
export interface ChangeHeaderResponse {
  readonly change: ChangeDetail
  readonly pending: readonly string[]
  /** The Host serves the deferred parts on demand; absent means the older read. */
  readonly parts?: boolean
  readonly workspace?: string
  readonly version?: number
}

/** The artifact bodies a change detail defers until after its first paint. */
export interface ChangeBodies {
  readonly artifacts: {
    readonly proposal: string | null
    readonly design: string | null
    readonly tasks: string | null
  }
  readonly specs: readonly DeltaSpec[]
  /** Archived deltas parse from the bodies read with them. */
  readonly deltas?: readonly Delta[]
  readonly summary?: string | null
  readonly taskFilePaths?: readonly string[]
}

/** The deferred-bodies response. */
export interface ChangeBodiesResponse {
  readonly bodies: ChangeBodies
  readonly workspace?: string
  readonly version?: number
}

/** The parts of a change the Host reads after its header has painted. */
export interface ChangeExtra {
  readonly deltas: readonly Delta[]
  readonly taskFiles: readonly TaskFile[]
  readonly commit: CommitFact | null
}

/** The extra change response. */
export interface ChangeExtraResponse {
  readonly extra: ChangeExtra
  readonly workspace?: string
  readonly version?: number
}

/** The Active CLI progress of one change, confirmed after its text paints. */
export interface ChangeCliProgress {
  readonly status: string
  readonly completedTasks: number
  readonly totalTasks: number
  readonly phase?: Phase
}

/**
 * One named change part and the binding its own response confirmed. A part
 * read for another workspace or an older version never merges into the header.
 */
export interface PartRead<T> {
  readonly value: T
  readonly workspace?: string
  readonly version?: number
}

/** One affected active row after a save; `row: null` means it left the family. */
export interface ActiveRowResponse {
  readonly row: ChangeRow | null
  readonly workspace?: string
  readonly version?: number
}

/** One row of the capability inventory. */
export interface CapabilitySummary {
  readonly id: string
  readonly requirementCount: number
  readonly purpose?: string
  readonly modified?: string | null
  readonly lastChange?: HistoryEntry | null
  readonly commit?: CommitFact | null
}

/** One accepted capability spec. */
export interface CapabilityDetail {
  readonly id: string
  readonly requirementCount: number
  readonly body: string
  readonly modified: string
  readonly purpose?: string
  readonly requirements?: readonly Requirement[]
  readonly history?: readonly HistoryEntry[]
  readonly commit?: CommitFact | null
  /** Reads the fast part still waits for; absent means the view is complete. */
  readonly pending?: readonly string[]
  readonly workspace?: string
  readonly version?: number
}

/** The capability inventory and the binding its successful read confirmed. */
export interface CapabilityInventory {
  readonly capabilities: readonly CapabilitySummary[]
  readonly workspace?: string
  readonly version?: number
}

/** The fast capability response: the accepted body, with requirements and history pending. */
export interface CapabilityHeaderResponse {
  readonly capability: CapabilityDetail
  readonly pending: readonly string[]
  readonly workspace?: string
  readonly version?: number
}

/** The parts of a capability the Host reads after its body has painted. */
export interface CapabilityExtra {
  readonly purpose: string
  readonly requirements: readonly Requirement[]
  readonly history: readonly HistoryEntry[]
  readonly commit: CommitFact | null
}

/** The extra capability response. */
export interface CapabilityExtraResponse {
  readonly extra: CapabilityExtra
  readonly workspace?: string
  readonly version?: number
}

/** Where one address points; exactly four shapes exist. */
export type OpenSpecTarget =
  | { readonly view: 'root'; readonly segment: 'changes' | 'specs' }
  | {
      readonly view: 'change'
      readonly name: string
      readonly archived?: true
      readonly artifact?: ArtifactKind
    }
  | { readonly view: 'capability'; readonly id: string }

const CHANGE_SEGMENT = 'dsh-resource://openspec/change/'
const ARCHIVED_CHANGE_SEGMENT = 'dsh-resource://openspec/archive-change/'
const CAPABILITY_SEGMENT = 'dsh-resource://openspec/spec/'

/** The one canonical address for an active change; artifact selection is tab state. */
export function changeAddress(name: string, artifact?: ArtifactKind): string {
  return `${CHANGE_SEGMENT}${encodeURIComponent(name)}${artifact === undefined ? '' : `/${artifact}`}`
}

/** The one canonical address for an archived change; never the active address. */
export function archivedChangeAddress(name: string, artifact?: ArtifactKind): string {
  return `${ARCHIVED_CHANGE_SEGMENT}${encodeURIComponent(name)}${artifact === undefined ? '' : `/${artifact}`}`
}

function isArtifactKind(value: string): value is ArtifactKind {
  return (ARTIFACT_KINDS as readonly string[]).includes(value)
}

/** A change address's name plus its optional artifact selection. */
function changeSegment(
  address: string,
  prefix: string,
): { name: string; artifact?: ArtifactKind } | undefined {
  if (!address.startsWith(prefix)) return undefined
  const rest = address.slice(prefix.length)
  if (rest === '' || rest.includes('?') || rest.includes('#')) return undefined
  const parts = rest.split('/')
  if (parts.length > 2) return undefined
  let name: string
  try {
    name = decodeURIComponent(parts[0] ?? '')
  } catch {
    return undefined
  }
  if (name === '') return undefined
  const encodedArtifact = parts[1]
  if (encodedArtifact === undefined) return { name }
  let artifact: string
  try {
    artifact = decodeURIComponent(encodedArtifact)
  } catch {
    return undefined
  }
  if (!isArtifactKind(artifact)) return undefined
  return { name, artifact }
}

/** The one canonical address for a capability. */
export function capabilityAddress(id: string): string {
  return `${CAPABILITY_SEGMENT}${encodeURIComponent(id)}`
}

/** The decoded remainder of a one-segment resource address, or undefined. */
function singleSegment(address: string, prefix: string): string | undefined {
  if (!address.startsWith(prefix)) return undefined
  const rest = address.slice(prefix.length)
  if (rest === '' || rest.includes('/') || rest.includes('?') || rest.includes('#'))
    return undefined
  try {
    const value = decodeURIComponent(rest)
    return value === '' ? undefined : value
  } catch {
    return undefined
  }
}

/** Parse exactly the documented shapes; reject everything else. */
export function openSpecTarget(address: string): OpenSpecTarget | undefined {
  if (address === ROOT_ADDRESS) return { view: 'root', segment: 'changes' }
  if (address === SPECS_ADDRESS) return { view: 'root', segment: 'specs' }
  const archived = changeSegment(address, ARCHIVED_CHANGE_SEGMENT)
  if (archived !== undefined) {
    return {
      view: 'change',
      name: archived.name,
      archived: true,
      ...(archived.artifact === undefined ? {} : { artifact: archived.artifact }),
    }
  }
  const change = changeSegment(address, CHANGE_SEGMENT)
  if (change !== undefined) return { view: 'change', ...change }
  const id = singleSegment(address, CAPABILITY_SEGMENT)
  if (id !== undefined) return { view: 'capability', id }
  return undefined
}

/** Whether the panel claims an address. */
export function canOpenOpenSpec(address: string): boolean {
  return openSpecTarget(address) !== undefined
}

/** Tab chip text: the change or capability name, or the root's name. */
export function openSpecTitle(address: string): string {
  const target = openSpecTarget(address)
  if (target?.view === 'change') return target.name
  if (target?.view === 'capability') return target.id
  return 'OpenSpec'
}

/**
 * Address of one workspace file in the shipped `file` resource provider.
 *
 * Assumption: the provider grammar is `dsh-resource://file/session/<id>/<path>`
 * with the session id and the workspace-relative path (forward slashes) taken
 * verbatim. The panel only observes these addresses; it never opens them.
 */
export function fileAddress(sessionId: string, path: string): string {
  return `dsh-resource://file/session/${sessionId}/${path}`
}

/**
 * What one observed file address affects: the active change whose path it is, or
 * the workspace's active membership when it is the changes directory itself.
 * Archived paths and every other address are not observed.
 */
export function observedChange(
  sessionId: string,
  address: string,
): { readonly name: string } | { readonly membership: true } | undefined {
  const prefix = `dsh-resource://file/session/${sessionId}/`
  if (!address.startsWith(prefix)) return undefined
  const path = address.slice(prefix.length)
  if (path === 'openspec/changes' || path === 'openspec/changes/') return { membership: true }
  if (!path.startsWith('openspec/changes/')) return undefined
  const rest = path.slice('openspec/changes/'.length)
  if (rest === '' || rest.startsWith('archive/') || rest === 'archive') return undefined
  const name = rest.split('/')[0]
  if (name === undefined || name === '') return undefined
  return { name }
}

/** The three fixed artifacts every change view observes. */
export type ChangeArtifactFile = 'proposal' | 'design' | 'tasks'

/** Workspace-relative path of one change artifact. */
export function changeArtifactPath(name: string, kind: ChangeArtifactFile): string {
  return `openspec/changes/${name}/${kind}.md`
}

/** Workspace-relative path of one delta spec. */
export function deltaSpecPath(name: string, capability: string): string {
  return `openspec/changes/${name}/specs/${capability}/spec.md`
}

/** Workspace-relative path of one accepted capability spec. */
export function capabilitySpecPath(id: string): string {
  return `openspec/specs/${id}/spec.md`
}

/** Every file a change view observes: its artifacts, loaded deltas and task files. */
export function changeWatchPaths(
  name: string,
  capabilities: readonly string[],
  taskPaths: readonly string[] = [],
): string[] {
  return [
    ...new Set([
      changeArtifactPath(name, 'proposal'),
      changeArtifactPath(name, 'design'),
      changeArtifactPath(name, 'tasks'),
      `openspec/changes/${name}/reviews/spec-review.md`,
      `openspec/changes/${name}/reviews/integration-review.md`,
      `openspec/changes/${name}/reviews`,
      `openspec/changes/${name}/design/approved`,
      ...capabilities.map((capability) => deltaSpecPath(name, capability)),
      ...taskPaths,
    ]),
  ]
}

/** Every file address the Changes segment observes for its active rows. */
export function changeListWatchAddresses(sessionId: string, rows: readonly ChangeRow[]): string[] {
  return rows
    .filter((row) => row.archived !== true)
    .flatMap((row) =>
      changeWatchPaths(row.name, row.deltaCapabilities ?? []).map((path) =>
        fileAddress(sessionId, path),
      ),
    )
}

/**
 * The directory entries the Changes segment observes: the active membership
 * root (new, renamed and archived changes) and each row's delta directory
 * (nested delta creation and deletion). Archived rows and the archive tree are
 * never observed.
 */
export function changeListDirectoryAddresses(
  sessionId: string,
  rows: readonly ChangeRow[],
): string[] {
  const paths = ['openspec/changes']
  for (const row of rows) {
    if (row.archived !== true) paths.push(`openspec/changes/${row.name}/specs`)
  }
  return paths.map((path) => fileAddress(sessionId, path))
}

/** Derived status of one row; an explicit host `phase` wins. */
export function derivePhase(row: {
  readonly status?: string
  readonly completedTasks?: number
  readonly totalTasks?: number
  readonly archived?: boolean
}): Phase {
  if (row.archived === true) return 'archived'
  if (row.status === 'no-tasks') return 'planning'
  if (row.status === 'complete') return 'complete'
  const total = row.totalTasks ?? 0
  if (total <= 0) return 'planning'
  const done = Math.min(Math.max(row.completedTasks ?? 0, 0), total)
  if (done >= total) return 'complete'
  if (done === 0) return 'ready-to-apply'
  return 'applying'
}

/** The phase a row renders: the host's field when present, otherwise derived. */
export function phaseOf(row: ChangeRow | ChangeDetail): Phase {
  return row.phase ?? derivePhase(row)
}

/** Every task done; a task-less change is not complete. */
export function isComplete(change: {
  readonly completedTasks: number
  readonly totalTasks: number
  readonly phase?: Phase
  readonly delivery?: DeliveryFact
}): boolean {
  if (change.delivery?.mode === 'invalid') return false
  if (change.delivery?.mode === 'record') {
    return (
      change.delivery.record.implementationPr?.state === 'merged' &&
      change.totalTasks > 0 &&
      change.completedTasks >= change.totalTasks
    )
  }
  if (change.totalTasks > 0) return change.completedTasks >= change.totalTasks
  return change.phase === 'complete'
}

/** Floored task completion percentage, or null when no tasks are written. */
export function taskPercent(row: {
  readonly completedTasks: number
  readonly totalTasks: number
}): number | null {
  if (row.totalTasks <= 0) return null
  const done = Math.min(Math.max(row.completedTasks, 0), row.totalTasks)
  return Math.floor((done * 100) / row.totalTasks)
}

/** Relative-time wording of a last-modified fact, e.g. `2h ago`. */
export function relativeLabel(
  modified: string | null | undefined,
  now: Date = new Date(),
): string | null {
  if (modified === null || modified === undefined) return null
  const at = new Date(modified).getTime()
  if (Number.isNaN(at)) return null
  const { unit, n } = primitives.relativeTime(at, now.getTime())
  if (unit === 'now') return 'just now'
  const suffix: Record<Exclude<RelativeTimeUnit, 'now'>, string> = {
    minutes: 'm',
    hours: 'h',
    days: 'd',
    months: 'mo',
    years: 'y',
  }
  return `${String(n)}${suffix[unit]} ago`
}

/** The `YYYY-MM-DD` date of an ISO timestamp or archive-date prefix, or null. */
export function isoDate(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const direct = /^(\d{4}-\d{2}-\d{2})/.exec(value)
  if (direct?.[1] !== undefined) return direct[1]
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

function two(value: number): string {
  return String(value).padStart(2, '0')
}

/** Trim a summary; an absent or blank value renders nothing. */
export function summaryText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/** Case-insensitive in-memory search across the given values; blank matches all. */
export function matchesQuery(
  query: string,
  ...values: readonly (string | null | undefined)[]
): boolean {
  const needle = query.trim().toLowerCase()
  if (needle === '') return true
  return values.some((value) => typeof value === 'string' && value.toLowerCase().includes(needle))
}

/** Unfinished changes first, stable within each group. */
export function sortChanges(rows: readonly ChangeRow[]): ChangeRow[] {
  return [...rows].sort(
    (left, right) => Number(left.status === 'complete') - Number(right.status === 'complete'),
  )
}

/** Archived changes newest first by archive date, stable for missing dates. */
export function sortArchived(rows: readonly ChangeRow[]): ChangeRow[] {
  return [...rows].sort((left, right) =>
    (right.archivedAt ?? '').localeCompare(left.archivedAt ?? ''),
  )
}

/** History newest first by archive date, stable for missing dates. */
export function sortHistory(entries: readonly HistoryEntry[]): HistoryEntry[] {
  return [...entries].sort((left, right) => right.date.localeCompare(left.date))
}

/** One parsed task line: its checkbox state and verbatim description. */
export interface TaskLine {
  readonly done: boolean
  readonly description: string
}

/**
 * The pinned OpenSpec CLI's exact task-line grammar, ported verbatim from
 * `@fission-ai/openspec@1.15.0` `dist/utils/task-progress.js`: any CommonMark
 * list marker, optional leading whitespace, a one-token checkbox whose marker
 * may be blank (`[]`, `[~]`, `[ x ]`), only `x`/`X` counts done, and a
 * single-token label followed by `(` or `[` is a link bullet, not a task.
 */
export const TASK_LINE_PATTERN =
  /^\s*(?:[-*+]|\d{1,9}[.)])\s*\[(?:\s*([^\]\s]?)\s*\](?![([])|\s+\])\s*(.*)/

/** Parse every task line in document order. */
export function parseTaskLines(content: string): TaskLine[] {
  const tasks: TaskLine[] = []
  for (const line of content.split(/\r?\n/)) {
    const match = TASK_LINE_PATTERN.exec(line)
    if (match === null) continue
    tasks.push({
      done: (match[1] ?? '').toLowerCase() === 'x',
      description: (match[2] ?? '').trim(),
    })
  }
  return tasks
}

/** Tasks grouped by the file's `##` headings. */
export interface TaskGroup {
  readonly title: string
  readonly tasks: readonly TaskLine[]
}

/** Split a tasks file into its `##` sections; lines before one form an untitled group. */
export function parseTaskGroups(content: string): TaskGroup[] {
  const groups: Array<{ title: string; tasks: TaskLine[] }> = []
  let current: { title: string; tasks: TaskLine[] } | undefined
  const open = (title: string): { title: string; tasks: TaskLine[] } => {
    const group = { title, tasks: [] }
    groups.push(group)
    return group
  }
  for (const line of content.split(/\r?\n/)) {
    const heading = /^##\s+(.+)$/.exec(line)
    if (heading !== null) {
      current = open((heading[1] ?? '').trim())
      continue
    }
    const match = TASK_LINE_PATTERN.exec(line)
    if (match === null) continue
    if (current === undefined) current = open('')
    current.tasks.push({
      done: (match[1] ?? '').toLowerCase() === 'x',
      description: (match[2] ?? '').trim(),
    })
  }
  return groups
}

/** The root's three segments, in display order. */
export type RootSegment = 'changes' | 'specs' | 'archive'

/** Segment order in the root view. */
export const ROOT_SEGMENTS: readonly RootSegment[] = ['changes', 'specs', 'archive']

/** Storage the remembered segment needs; `sessionStorage` satisfies it. */
export interface SegmentStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** Namespaced, session-scoped key of the remembered root segment. */
export function segmentStorageKey(sessionId: string): string {
  return `dsh-setup-openspec-panel.root-segment.${sessionId}`
}

/** Whether a stored value is a known segment. */
export function isRootSegment(value: unknown): value is RootSegment {
  return value === 'changes' || value === 'specs' || value === 'archive'
}

/** Read the remembered segment; an absent, unknown, or unreadable value is undefined. */
export function readSegment(
  storage: SegmentStorage | undefined,
  sessionId: string,
): RootSegment | undefined {
  if (storage === undefined) return undefined
  try {
    const value = storage.getItem(segmentStorageKey(sessionId))
    return isRootSegment(value) ? value : undefined
  } catch {
    return undefined
  }
}

/** Remember a segment for this session; storage failures are silent. */
export function writeSegment(
  storage: SegmentStorage | undefined,
  sessionId: string,
  segment: RootSegment,
): void {
  if (storage === undefined) return
  try {
    storage.setItem(segmentStorageKey(sessionId), segment)
  } catch {
    // Private modes and blocked storage forget the segment; the address wins.
  }
}

/** The segment a root body mounts on: explicit Specs wins, else remembered, else Changes. */
export function initialRootSegment(
  explicit: 'changes' | 'specs',
  stored: RootSegment | undefined,
): RootSegment {
  return explicit === 'specs' ? 'specs' : (stored ?? 'changes')
}

/** The browser's sessionStorage, or undefined when the host blocks it. */
export function defaultSegmentStorage(): SegmentStorage | undefined {
  try {
    return typeof globalThis.sessionStorage === 'undefined' ? undefined : globalThis.sessionStorage
  } catch {
    return undefined
  }
}

/** One artifact segment in a change tab. */
export type ArtifactKind = 'proposal' | 'design' | 'specs' | 'tasks'

/** Segment order in a change tab. */
export const ARTIFACT_KINDS: readonly ArtifactKind[] = ['proposal', 'design', 'specs', 'tasks']

/** Whether the change carries this artifact kind. */
export function hasArtifact(change: ChangeDetail, kind: ArtifactKind): boolean {
  if (kind === 'specs') {
    return (
      (change.deltas?.length ?? 0) > 0 ||
      change.specs.length > 0 ||
      (change.presence?.specs ?? 0) > 0
    )
  }
  // Archived changes may carry only nested tasks/**/*.md files; an active change
  // may carry CLI-confirmed tasks at a schema-defined path the local walk cannot
  // see, so its Tasks tab stays available and the named part reads the file.
  if (kind === 'tasks') {
    return (
      change.artifacts.tasks !== null ||
      (change.taskFiles?.length ?? 0) > 0 ||
      (change.taskFilePaths?.length ?? 0) > 0 ||
      change.presence?.tasks === true ||
      (change.archived !== true && change.totalTasks > 0)
    )
  }
  return change.artifacts[kind] !== null || change.presence?.[kind] === true
}

/** Distinct capabilities a delta list touches, in order. */
export function deltaCapabilities(deltas: readonly Delta[]): string[] {
  return [...new Set(deltas.map((delta) => delta.capability))]
}

/** The first artifact the change carries; proposal when it carries none. */
export function initialArtifact(change: ChangeDetail): ArtifactKind {
  return ARTIFACT_KINDS.find((kind) => hasArtifact(change, kind)) ?? 'proposal'
}

/** A read that has not settled, failed with its cause, or succeeded. */
export type ReadState<T> =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly message: string }
  | { readonly phase: 'ready'; readonly value: T }

/** The initial state every panel read starts in. */
export const LOADING = { phase: 'loading' } as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function integer(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function decodePresence(value: unknown): ChangePresence {
  if (!isRecord(value)) return { proposal: false, design: false, tasks: false, specs: 0 }
  return {
    proposal: value.proposal === true,
    design: value.design === true,
    tasks: value.tasks === true,
    specs: integer(value.specs) ?? 0,
  }
}

/** A commit's page is kept only as a plain web link; anything else is dropped. */
const COMMIT_PAGE = /^https?:\/\/[^\s"'<>]+$/

function decodeCommit(value: unknown): CommitFact | null {
  if (!isRecord(value) || typeof value.short !== 'string' || value.short.trim() === '') return null
  const url = typeof value.url === 'string' && COMMIT_PAGE.test(value.url) ? value.url : undefined
  return {
    short: value.short,
    at: typeof value.at === 'string' ? value.at : '',
    subject: typeof value.subject === 'string' ? value.subject : '',
    ...(url === undefined ? {} : { url }),
  }
}

function decodePhase(value: unknown): Phase | undefined {
  return value === 'planning' ||
    value === 'ready-to-apply' ||
    value === 'applying' ||
    value === 'complete' ||
    value === 'archived'
    ? value
    : undefined
}

/** Additive delta capability ids; a malformed value falls back to the fixed artifacts. */
function decodeDeltaCapabilities(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
}

function decodeChangeRow(value: unknown): ChangeRow | undefined {
  if (!isRecord(value) || typeof value.name !== 'string' || value.name.trim() === '')
    return undefined
  const completedTasks = integer(value.completedTasks) ?? 0
  const totalTasks = integer(value.totalTasks) ?? 0
  const phase = decodePhase(value.phase)
  const deltaCapabilities = decodeDeltaCapabilities(value.deltaCapabilities)
  const review = decodeReview(value.review)
  return {
    name: value.name,
    completedTasks,
    totalTasks,
    status: typeof value.status === 'string' ? value.status : 'no-tasks',
    presence: decodePresence(value.presence),
    ...(phase === undefined ? {} : { phase }),
    ...(typeof value.archived === 'boolean' ? { archived: value.archived } : {}),
    ...(value.archivedAt === undefined ? {} : { archivedAt: stringOrNull(value.archivedAt) }),
    ...(value.summary === undefined ? {} : { summary: summaryText(value.summary) }),
    ...(value.why === undefined ? {} : { why: summaryText(value.why) }),
    ...(value.requirementCount === undefined
      ? {}
      : { requirementCount: integer(value.requirementCount) ?? 0 }),
    ...(deltaCapabilities === undefined ? {} : { deltaCapabilities }),
    ...(value.modified === undefined ? {} : { modified: stringOrNull(value.modified) }),
    ...(value.commit === undefined ? {} : { commit: decodeCommit(value.commit) }),
    ...(review === undefined ? {} : { review }),
  }
}

function decodeReview(value: unknown): ReviewView | undefined {
  if (!isRecord(value) || !isRecord(value.canonical)) return undefined
  const canonicalState = value.canonical.state
  if (
    canonicalState !== 'incomplete' &&
    canonicalState !== 'pending' &&
    canonicalState !== 'findings' &&
    canonicalState !== 'stale' &&
    canonicalState !== 'pass'
  )
    return undefined
  const overlay =
    value.overlay === 'reviewing' ||
    value.overlay === 'unavailable' ||
    value.overlay === 'draft' ||
    value.overlay === 'cancelled'
      ? value.overlay
      : undefined
  const effective =
    value.effective === 'incomplete' ||
    value.effective === 'pending' ||
    value.effective === 'findings' ||
    value.effective === 'stale' ||
    value.effective === 'pass' ||
    value.effective === 'reviewing' ||
    value.effective === 'unavailable' ||
    value.effective === 'draft' ||
    value.effective === 'cancelled'
      ? value.effective
      : canonicalState
  const callable = isRecord(value.callableReviewer)
    ? (value.callableReviewer as unknown as CallableReviewer)
    : null
  return {
    canonical: value.canonical as unknown as CanonicalAdmission,
    ...(overlay === undefined ? {} : { overlay }),
    effective,
    callableReviewer: callable,
    sessionAvailable: value.sessionAvailable === true,
    hostAvailable: value.hostAvailable === true,
  }
}

function decodeChangeRows(value: unknown): ChangeRow[] | undefined {
  if (!Array.isArray(value)) return undefined
  const rows: ChangeRow[] = []
  for (const entry of value) {
    const row = decodeChangeRow(entry)
    if (row === undefined) return undefined
    rows.push(row)
  }
  return rows
}

function decodeCounts(
  value: unknown,
  changes: readonly ChangeRow[],
  archived: readonly ChangeRow[],
): WorkspaceCounts {
  const record = isRecord(value) ? value : undefined
  return {
    active: integer(record?.active) ?? changes.length,
    archived: integer(record?.archived) ?? archived.length,
    capabilities: integer(record?.capabilities) ?? 0,
  }
}

/** Segments the Host reports as still missing a total. */
function decodePending(value: unknown): TotalsSegment[] {
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is TotalsSegment => entry === 'archive' || entry === 'specs')
}

function decodeChangeList(body: Record<string, unknown>): ChangeListResponse | undefined {
  const changes = decodeChangeRows(body.changes)
  if (changes === undefined) return undefined
  const archived = body.archived === undefined ? [] : decodeChangeRows(body.archived)
  if (archived === undefined) return undefined
  const workspace = typeof body.workspace === 'string' ? body.workspace : undefined
  const version = integer(body.version)
  return {
    changes,
    archived,
    counts: decodeCounts(body.counts, changes, archived),
    pending: decodePending(body.pending),
    ...(workspace === undefined ? {} : { workspace }),
    ...(version === undefined ? {} : { version }),
  }
}

/** Decode the totals response; a segment read may carry only its own count. */
export function decodeCountsResponse(body: Record<string, unknown>): CountsResponse | undefined {
  const record = isRecord(body.counts) ? body.counts : undefined
  const active = integer(record?.active)
  const archived = integer(record?.archived)
  const capabilities = integer(record?.capabilities)
  if (active === undefined && archived === undefined && capabilities === undefined) return undefined
  const workspace = typeof body.workspace === 'string' ? body.workspace : undefined
  const version = integer(body.version)
  return {
    counts: {
      ...(active === undefined ? {} : { active }),
      ...(archived === undefined ? {} : { archived }),
      ...(capabilities === undefined ? {} : { capabilities }),
    },
    pending: decodePending(body.pending),
    ...(workspace === undefined ? {} : { workspace }),
    ...(version === undefined ? {} : { version }),
  }
}

function decodeRequirementScenario(value: unknown): RequirementScenario | undefined {
  if (!isRecord(value) || typeof value.name !== 'string') return undefined
  return { name: value.name, rawText: typeof value.rawText === 'string' ? value.rawText : '' }
}

function decodeRequirement(value: unknown): Requirement | undefined {
  if (!isRecord(value) || typeof value.name !== 'string') return undefined
  const scenarios: RequirementScenario[] = []
  if (Array.isArray(value.scenarios)) {
    for (const entry of value.scenarios) {
      const scenario = decodeRequirementScenario(entry)
      if (scenario !== undefined) scenarios.push(scenario)
    }
  }
  return { name: value.name, text: typeof value.text === 'string' ? value.text : '', scenarios }
}

function decodeRequirements(value: unknown): Requirement[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value)) return undefined
  const requirements: Requirement[] = []
  for (const entry of value) {
    const requirement = decodeRequirement(entry)
    if (requirement === undefined) return undefined
    requirements.push(requirement)
  }
  return requirements
}

function decodeOperation(value: unknown): DeltaOperation | undefined {
  return value === 'ADDED' || value === 'MODIFIED' || value === 'REMOVED' || value === 'RENAMED'
    ? value
    : undefined
}

function decodeRename(value: unknown): { from: string; to: string } | undefined {
  if (!isRecord(value) || typeof value.from !== 'string' || typeof value.to !== 'string')
    return undefined
  return { from: value.from, to: value.to }
}

function decodeDelta(value: unknown): Delta | undefined {
  if (!isRecord(value) || typeof value.capability !== 'string') return undefined
  const operation = decodeOperation(value.operation)
  if (operation === undefined) return undefined
  const requirements = decodeRequirements(value.requirements)
  if (requirements === undefined) return undefined
  const rename = decodeRename(value.rename)
  return {
    capability: value.capability,
    operation,
    requirements,
    ...(rename === undefined ? {} : { rename }),
  }
}

function decodeDeltas(value: unknown): Delta[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value)) return undefined
  const deltas: Delta[] = []
  for (const entry of value) {
    const delta = decodeDelta(entry)
    if (delta === undefined) return undefined
    deltas.push(delta)
  }
  return deltas
}

function decodeDeltaSpecs(value: unknown): DeltaSpec[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value)) return undefined
  const specs: DeltaSpec[] = []
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.capability !== 'string') return undefined
    specs.push({
      capability: entry.capability,
      body: typeof entry.body === 'string' ? entry.body : '',
      modified: typeof entry.modified === 'string' ? entry.modified : '',
    })
  }
  return specs
}

function decodeArtifacts(value: unknown): ChangeDetail['artifacts'] | undefined {
  if (!isRecord(value)) return undefined
  const field = (key: 'proposal' | 'design' | 'tasks'): string | null | undefined => {
    const raw = value[key]
    if (raw === undefined || raw === null) return null
    return typeof raw === 'string' ? raw : undefined
  }
  const proposal = field('proposal')
  const design = field('design')
  const tasks = field('tasks')
  if (proposal === undefined || design === undefined || tasks === undefined) return undefined
  return { proposal, design, tasks }
}

function decodeTaskFiles(value: unknown): TaskFile[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value)) return undefined
  const files: TaskFile[] = []
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.path !== 'string' || typeof entry.body !== 'string')
      return undefined
    files.push({
      path: entry.path,
      body: entry.body,
      ...(typeof entry.modified === 'string' ? { modified: entry.modified } : {}),
    })
  }
  return files
}

/** One artifact selector the first response used; a malformed value is dropped. */
function decodeArtifactKind(value: unknown): ArtifactKind | undefined {
  return value === 'proposal' || value === 'design' || value === 'specs' || value === 'tasks'
    ? value
    : undefined
}

/** Workspace-relative task paths from the local walk; a malformed value is dropped. */
function decodeTaskFilePaths(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter((entry): entry is string => typeof entry === 'string' && entry !== '')
}

function decodeChangeDetail(value: unknown): ChangeDetail | undefined {
  if (!isRecord(value) || typeof value.name !== 'string') return undefined
  const artifacts = decodeArtifacts(value.artifacts)
  const specs = decodeDeltaSpecs(value.specs)
  const deltas = decodeDeltas(value.deltas)
  const taskFiles = decodeTaskFiles(value.taskFiles)
  if (
    artifacts === undefined ||
    specs === undefined ||
    deltas === undefined ||
    taskFiles === undefined
  )
    return undefined
  const phase = decodePhase(value.phase)
  const initial = decodeArtifactKind(value.initial)
  const taskFilePaths = decodeTaskFilePaths(value.taskFilePaths)
  const review = decodeReview(value.review)
  return {
    name: value.name,
    status: typeof value.status === 'string' ? value.status : 'no-tasks',
    completedTasks: integer(value.completedTasks) ?? 0,
    totalTasks: integer(value.totalTasks) ?? 0,
    artifacts,
    specs,
    modified: stringOrNull(value.modified),
    deltas,
    ...(taskFiles.length === 0 ? {} : { taskFiles }),
    ...(taskFilePaths === undefined ? {} : { taskFilePaths }),
    ...(initial === undefined ? {} : { initial }),
    ...(value.presence === undefined ? {} : { presence: decodePresence(value.presence) }),
    ...(phase === undefined ? {} : { phase }),
    ...(typeof value.archived === 'boolean' ? { archived: value.archived } : {}),
    ...(value.archivedAt === undefined ? {} : { archivedAt: stringOrNull(value.archivedAt) }),
    ...(value.summary === undefined ? {} : { summary: summaryText(value.summary) }),
    ...(value.commit === undefined ? {} : { commit: decodeCommit(value.commit) }),
    ...(review === undefined ? {} : { review }),
  }
}

function decodeHistoryEntry(value: unknown): HistoryEntry | undefined {
  if (!isRecord(value) || typeof value.name !== 'string' || typeof value.date !== 'string')
    return undefined
  return {
    name: value.name,
    date: value.date,
    completedTasks: integer(value.completedTasks) ?? 0,
    totalTasks: integer(value.totalTasks) ?? 0,
    commit: decodeCommit(value.commit),
  }
}

function decodeHistory(value: unknown): HistoryEntry[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value)) return undefined
  const history: HistoryEntry[] = []
  for (const entry of value) {
    const decoded = decodeHistoryEntry(entry)
    if (decoded === undefined) return undefined
    history.push(decoded)
  }
  return history
}

function decodeCapabilityRows(value: unknown): CapabilitySummary[] | undefined {
  if (!Array.isArray(value)) return undefined
  const rows: CapabilitySummary[] = []
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== 'string') return undefined
    const lastChange = decodeHistoryEntry(entry.lastChange)
    rows.push({
      id: entry.id,
      requirementCount: integer(entry.requirementCount) ?? 0,
      ...(entry.purpose === undefined ? {} : { purpose: summaryText(entry.purpose) ?? undefined }),
      ...(entry.modified === undefined ? {} : { modified: stringOrNull(entry.modified) }),
      ...(entry.lastChange === undefined || entry.lastChange === null ? {} : { lastChange }),
      ...(entry.commit === undefined ? {} : { commit: decodeCommit(entry.commit) }),
    })
  }
  return rows
}

function decodeCapabilityDetail(value: unknown): CapabilityDetail | undefined {
  if (!isRecord(value) || typeof value.id !== 'string') return undefined
  const requirements = decodeRequirements(value.requirements)
  const history = decodeHistory(value.history)
  if (requirements === undefined || history === undefined) return undefined
  const capability: CapabilityDetail = {
    id: value.id,
    requirementCount: integer(value.requirementCount) ?? 0,
    body: typeof value.body === 'string' ? value.body : '',
    modified: typeof value.modified === 'string' ? value.modified : '',
    requirements,
    history,
  }
  return {
    ...capability,
    ...(value.purpose === undefined ? {} : { purpose: summaryText(value.purpose) ?? undefined }),
    ...(value.commit === undefined ? {} : { commit: decodeCommit(value.commit) }),
  }
}

/** Decode the extra change read; malformed parts are not understood. */
export function decodeChangeExtra(body: Record<string, unknown>): ChangeExtra | undefined {
  if (!isRecord(body.extra)) return undefined
  const extra = body.extra
  const deltas = decodeDeltas(extra.deltas)
  const taskFiles = decodeTaskFiles(extra.taskFiles)
  if (deltas === undefined || taskFiles === undefined) return undefined
  return { deltas, taskFiles, commit: decodeCommit(extra.commit) }
}

/** Decode the extra capability read; malformed parts are not understood. */
export function decodeCapabilityExtra(body: Record<string, unknown>): CapabilityExtra | undefined {
  if (!isRecord(body.extra)) return undefined
  const extra = body.extra
  const requirements = decodeRequirements(extra.requirements)
  const history = decodeHistory(extra.history)
  if (requirements === undefined || history === undefined) return undefined
  return {
    purpose: typeof extra.purpose === 'string' ? extra.purpose : '',
    requirements,
    history,
    commit: decodeCommit(extra.commit),
  }
}

/** Decode the deferred change bodies; malformed parts are not understood. */
export function decodeChangeBodies(body: Record<string, unknown>): ChangeBodies | undefined {
  if (!isRecord(body.bodies)) return undefined
  const bodies = body.bodies
  const artifacts = decodeArtifacts(bodies.artifacts)
  const specs = decodeDeltaSpecs(bodies.specs)
  const deltas = decodeDeltas(bodies.deltas)
  if (artifacts === undefined || specs === undefined || deltas === undefined) return undefined
  const taskFilePaths = decodeTaskFilePaths(bodies.taskFilePaths)
  return {
    artifacts,
    specs,
    ...(bodies.deltas === undefined ? {} : { deltas }),
    ...(bodies.summary === undefined ? {} : { summary: summaryText(bodies.summary) }),
    ...(taskFilePaths === undefined ? {} : { taskFilePaths }),
  }
}

/** The named change reads an opened detail can perform after its first paint. */
export interface ChangeParts {
  readonly bodies?: ChangeBodies
  readonly deltas?: readonly Delta[]
  readonly taskFiles?: readonly TaskFile[]
  readonly commit?: CommitFact | null
  readonly progress?: ChangeCliProgress
  /** The Host-issued workspace identity these parts were read for. */
  readonly workspace?: string
  /** The workspace data version these parts describe. */
  readonly version?: number
}

/** Whether one advertised pending name was answered by the parts merged so far. */
function partSettled(part: string, parts: ChangeParts): boolean {
  if (part === 'bodies') return parts.bodies !== undefined
  if (part === 'deltas') return parts.deltas !== undefined || parts.bodies?.deltas !== undefined
  if (part === 'tasks') return parts.taskFiles !== undefined
  if (part === 'commit') return parts.commit !== undefined
  if (part === 'progress') return parts.progress !== undefined
  return false
}

/** The newest parseable ISO time among the given values. */
function newestOf(times: readonly (string | null | undefined)[]): string | null {
  let newest: string | null = null
  for (const time of times) {
    if (typeof time !== 'string' || Number.isNaN(Date.parse(time))) continue
    if (newest === null || Date.parse(time) > Date.parse(newest)) newest = time
  }
  return newest
}

/**
 * Merge the named reads into the painted detail. Deferred bodies replace their
 * artifact fields, task file times may advance the modification fact, and each
 * merged part leaves the pending list.
 */
export function mergeChangeParts(detail: ChangeDetail, parts: ChangeParts): ChangeDetail {
  if (
    parts.bodies === undefined &&
    parts.deltas === undefined &&
    parts.taskFiles === undefined &&
    parts.commit === undefined &&
    parts.progress === undefined
  ) {
    return detail
  }
  // Parts read for another workspace, or before the version now painted, are
  // obsolete: only the fresh fast artifact may show for the current binding.
  if (
    parts.workspace !== undefined &&
    detail.workspace !== undefined &&
    parts.workspace !== detail.workspace
  ) {
    return detail
  }
  if (
    parts.version !== undefined &&
    detail.version !== undefined &&
    parts.version < detail.version
  ) {
    return detail
  }
  const bodies = parts.bodies
  const taskFiles = parts.taskFiles ?? detail.taskFiles
  return {
    ...detail,
    ...(bodies === undefined
      ? {}
      : {
          artifacts: bodies.artifacts,
          specs: bodies.specs,
          ...(bodies.deltas === undefined ? {} : { deltas: bodies.deltas }),
          summary: summaryText(detail.summary) ?? bodies.summary ?? detail.summary,
          ...(bodies.taskFilePaths === undefined ? {} : { taskFilePaths: bodies.taskFilePaths }),
        }),
    ...(parts.deltas === undefined ? {} : { deltas: parts.deltas }),
    ...(taskFiles === undefined ? {} : { taskFiles }),
    ...(parts.commit === undefined ? {} : { commit: parts.commit }),
    ...(parts.progress === undefined
      ? {}
      : {
          status: parts.progress.status,
          completedTasks: parts.progress.completedTasks,
          totalTasks: parts.progress.totalTasks,
          ...(parts.progress.phase === undefined ? {} : { phase: parts.progress.phase }),
        }),
    // A schema-defined task path may carry the newest time the header had not seen.
    modified: newestOf([detail.modified, ...(taskFiles ?? []).map((file) => file.modified)]),
    pending: (detail.pending ?? []).filter((part) => !partSettled(part, parts)),
  }
}

/** Merge the change's header paint with the readers that arrived after it. */
export function mergeChangeDetail(detail: ChangeDetail, extra: ChangeExtra): ChangeDetail {
  return {
    ...detail,
    deltas: extra.deltas,
    taskFiles: extra.taskFiles,
    commit: extra.commit,
    pending: [],
  }
}

/** Merge the capability's accepted body with its requirements and history. */
export function mergeCapabilityDetail(
  detail: CapabilityDetail,
  extra: CapabilityExtra,
): CapabilityDetail {
  return {
    ...detail,
    purpose: extra.purpose === '' ? detail.purpose : extra.purpose,
    requirements: extra.requirements,
    history: extra.history,
    commit: extra.commit,
    pending: [],
  }
}

/** The view kinds a stored read is kept per. */
export type ReadView = 'changes' | 'archive' | 'specs' | 'change' | 'capability'

/**
 * A completion that belongs to a session binding the panel has left. It must
 * paint nothing and must not reach page memory.
 */
export class StaleBindingError extends Error {}

/** The Host no longer knows the session; the view must clear its content. */
export class SessionLostError extends Error {}

/** The Host confirmed the item is absent from the requested family; clear its card. */
export class AbsentItemError extends Error {}

/** One central report of a session's binding being confirmed, rebound or lost. */
export type BindingNotice =
  | { readonly kind: 'confirmed'; readonly sessionId: string }
  | { readonly kind: 'rebound'; readonly sessionId: string }
  | {
      readonly kind: 'advanced'
      readonly sessionId: string
      readonly workspace: string
      readonly version: number
    }
  | { readonly kind: 'lost'; readonly sessionId: string; readonly message: string }
  /** A write this page saw: views of its workspace (or of one session) are stale. */
  | {
      readonly kind: 'invalidated'
      readonly sessionId: string
      readonly workspace?: string
      readonly version?: number
    }
  /** One active row's progress was confirmed by another view of this workspace. */
  | {
      readonly kind: 'row'
      readonly sessionId: string
      readonly workspace?: string
      readonly name: string
    }

const bindingListeners = new Set<(notice: BindingNotice) => void>()

/**
 * Subscribe a mounted view to the page's one binding-notice stream, so a
 * confirmation can seed an empty view and a loss clears every view at once,
 * including losses reported by a counter, preview or named-part read.
 */
export function onBindingNotice(listener: (notice: BindingNotice) => void): () => void {
  bindingListeners.add(listener)
  return () => bindingListeners.delete(listener)
}

function notifyBinding(notice: BindingNotice): void {
  for (const listener of [...bindingListeners]) listener(notice)
}

/** Ask mounted list views of one workspace to refresh one affected active row. */
export function notifyRowChanged(
  sessionId: string,
  workspace: string | undefined,
  name: string,
): void {
  notifyBinding({
    kind: 'row',
    sessionId,
    ...(workspace === undefined ? {} : { workspace }),
    name,
  })
}

/** Tell mounted views of one session that canonical or overlay admission changed. */
export function notifyAdmissionChanged(sessionId: string, workspace?: string): void {
  notifyBinding({
    kind: 'invalidated',
    sessionId,
    ...(workspace === undefined ? {} : { workspace }),
  })
}

/**
 * How many panel views of this page hold one session open. The views are the
 * page's current connection to the Host: the last one unmounting drops the
 * confirmations, so a reopened panel never paints a workspace the Host may have
 * changed while it was closed.
 */
const sessionHolds = new Map<string, number>()

/** Hold the page's binding for one session; the returned release runs at unmount. */
export function holdSessionBinding(sessionId: string): () => void {
  sessionHolds.set(sessionId, (sessionHolds.get(sessionId) ?? 0) + 1)
  let held = true
  return () => {
    if (!held) return
    held = false
    const remaining = (sessionHolds.get(sessionId) ?? 1) - 1
    if (remaining > 0) {
      sessionHolds.set(sessionId, remaining)
      return
    }
    sessionHolds.delete(sessionId)
    sessionBindings.delete(sessionId)
    // A reply still in flight belongs to the connection that just closed: it
    // must not re-establish the binding for the next one.
    bindingGenerations.set(sessionId, bindingGeneration(sessionId) + 1)
  }
}

/** Whether a mounted panel view currently holds this session open. */
function sessionHeld(sessionId: string): boolean {
  return (sessionHolds.get(sessionId) ?? 0) > 0
}

/**
 * The last successful value this page load read, keyed by the Host-issued
 * workspace identity. A value never crosses a workspace or a connection
 * binding: only a response that confirmed the identity records one.
 */
const lastReads = new Map<string, unknown>()

/** The Host-issued workspace identity last confirmed for one session. */
const sessionBindings = new Map<string, { readonly workspace: string; readonly version?: number }>()

/**
 * The newest data version this page confirmed per workspace, advanced by a
 * write this page performed. A completion below it describes a state the page
 * already superseded, so it is re-read instead of published.
 */
const workspaceVersions = new Map<string, number>()

/**
 * A binding generation per session: any response that confirms a different
 * workspace than the one the session had advances it, so reads still in flight
 * for the old binding can be recognized and discarded.
 */
const bindingGenerations = new Map<string, number>()

/**
 * The last live version this page observed per resource address, so a resumed
 * view can tell whether the provider proves continuity from its previous read.
 */
const observedVersions = new Map<string, string>()

/**
 * Record one live resource version. `first` means nothing was remembered, so
 * continuity from the previous read is unproven; `changed` means the resource
 * moved while the view was not observing it.
 */
export function rememberObservedVersion(
  address: string,
  version: string,
): 'first' | 'continued' | 'changed' {
  const remembered = observedVersions.get(address)
  observedVersions.set(address, version)
  if (remembered === undefined) return 'first'
  return remembered === version ? 'continued' : 'changed'
}

/** Forget one observed resource version when its observation is lost. */
export function forgetObservedVersion(address: string): void {
  observedVersions.delete(address)
}

/** Whether this address had a confirmed live version on this page. */
export function hasObservedVersion(address: string): boolean {
  return observedVersions.has(address)
}

/**
 * Whether every watched address currently has a live remembered version, so
 * a visible return needs no source recheck.
 */
export function observationContinuous(addresses: readonly string[]): boolean {
  return addresses.length > 0 && addresses.every((address) => observedVersions.has(address))
}

/** One page-memory key: workspace, view, item and family. */
function readKey(workspace: string, view: ReadView, item: string, archived: boolean): string {
  return `${workspace}\u0000${view}\u0000${item}\u0000${archived ? 'archived' : 'active'}`
}

/** The workspace identity the Host last confirmed for this session, if any. */
export function workspaceOf(sessionId: string): string | undefined {
  return sessionBindings.get(sessionId)?.workspace
}

/** The data version the Host last confirmed for this session, if any. */
export function versionOf(sessionId: string): number | undefined {
  return sessionBindings.get(sessionId)?.version
}

/** The binding generation of one session; a root change or loss advances it. */
export function bindingGeneration(sessionId: string): number {
  return bindingGenerations.get(sessionId) ?? 0
}

/** The last successful value for a confirmed workspace and view, if any. */
export function lastReadForWorkspace<T>(
  workspace: string,
  view: ReadView,
  item = '',
  archived = false,
): T | undefined {
  return lastReads.get(readKey(workspace, view, item, archived)) as T | undefined
}

/**
 * The page-memory value to paint for one session and view, but only once the
 * Host confirmed that session's current binding.
 */
export function confirmedSnapshot<T>(sessionId: string, view: ReadView): T | undefined {
  const workspace = workspaceOf(sessionId)
  if (workspace === undefined) return undefined
  return lastReadForWorkspace<T>(workspace, view)
}

/**
 * Drop every page-memory value of one workspace after this page archived a
 * change there, so a later mount cannot paint the pre-archive rows. The known
 * version advances only to the version the Host reported: inventing one would
 * make every later reply look obsolete.
 */
export function invalidateWorkspaceReads(workspace: string, version?: number): void {
  const prefix = `${workspace}\u0000`
  for (const key of [...lastReads.keys()]) if (key.startsWith(prefix)) lastReads.delete(key)
  if (version === undefined) return
  if (version > (workspaceVersions.get(workspace) ?? 0)) workspaceVersions.set(workspace, version)
}

/** Forget every painted value and binding; one page load shares one seed map. */
export function clearReads(): void {
  lastReads.clear()
  sessionBindings.clear()
  workspaceVersions.clear()
  bindingGenerations.clear()
  observedVersions.clear()
  sessionHolds.clear()
}

/**
 * How a read treats the Host's shared snapshot. `false` joins a current
 * snapshot; `true` joins the read already running after an observed write;
 * `'verify'` forces the source even when the displayed version is stale, so a
 * user Retry never joins a snapshot from before the cause was fixed.
 */
export type ReadFreshness = boolean | 'verify' | ObservedFreshness

/** One observation-token freshness: the sorted live file versions of a save batch. */
export interface ObservedFreshness {
  readonly observe: string
}

/** A deterministic opaque id for one workspace-relative path; sessions of a workspace agree. */
function observationId(path: string): string {
  let a = 0x811c9dc5
  let b = 0x9e3779b9
  for (let index = 0; index < path.length; index += 1) {
    const code = path.charCodeAt(index)
    a = Math.imul(a ^ code, 0x01000193) >>> 0
    b = Math.imul(b ^ code, 0x85ebca6b) >>> 0
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`
}

/**
 * Build one observation token from the live file versions that triggered a
 * view's batch. Each address becomes a deterministic opaque id, so two
 * sessions observing one save produce the same token without carrying paths.
 */
export function observationFreshness(
  entries: readonly (readonly [string, string | undefined, string?])[],
): ReadFreshness {
  if (entries.length === 0) return true
  const parts = entries
    .map(([address, version, previousVersion]) => {
      const match = /^dsh-resource:\/\/file\/session\/[^/]+\/(.*)$/u.exec(address)
      const observed =
        version ?? (previousVersion === undefined ? 'absent' : `absent:${previousVersion}`)
      return `${observationId(match?.[1] ?? address)}@${observed}`
    })
    .sort()
  return { observe: parts.join('\n') }
}

/** The query fragment a read sends so the Host can reconcile or verify. */
function freshness(sessionId: string, fresh: ReadFreshness): string {
  if (fresh === false) return ''
  if (typeof fresh === 'object') {
    const version = versionOf(sessionId)
    return `&fresh=1${version === undefined ? '' : `&version=${String(version)}`}&observe=${encodeURIComponent(fresh.observe)}`
  }
  // A forced check carries no remembered version: sending an older one would
  // let the Host join a post-write read instead of checking the source.
  if (fresh === 'verify') return '&fresh=1'
  const version = versionOf(sessionId)
  return version === undefined ? '&fresh=1' : `&fresh=1&version=${String(version)}`
}

/** The Host's 400 cause that means the session itself is gone, not a bad item. */
function isSessionLoss(message: string, body: Record<string, unknown> | undefined): boolean {
  return body?.code === 'session' || /not live in this host|A session id is required/u.test(message)
}

/** The Host's refusal for a workspace that lost its local OpenSpec root. */
function isRootLoss(message: string, body: Record<string, unknown> | undefined): boolean {
  return body?.code === 'root' || /No workspace-local OpenSpec root was found/u.test(message)
}

/** The Host no longer knows this session: advance the binding and clear every view. */
function loseBinding(sessionId: string, message: string): void {
  bindingGenerations.set(sessionId, bindingGeneration(sessionId) + 1)
  sessionBindings.delete(sessionId)
  notifyBinding({ kind: 'lost', sessionId, message })
}

/**
 * Apply one Host response's binding. Only a mounted panel view holds the paint
 * permission, so a background check that ran while the panel was closed can never
 * leave a workspace behind for the next opening to paint. A response that
 * confirms a different workspace rebinds the whole page at once: every mounted
 * view clears the previous binding before anything new is painted.
 */
function applyBinding(
  sessionId: string,
  generation: number,
  workspace: string,
  version: number | undefined,
  held: boolean,
): void {
  // A background check is a read, not this connection's paint permission.
  if (!held || !sessionHeld(sessionId)) return
  const current = workspaceOf(sessionId)
  if (bindingGeneration(sessionId) !== generation) {
    // Another response rebound this session while this request ran. A
    // completion for the confirmed workspace may still paint; anything else
    // belongs to the root the panel already left.
    if (workspace !== current) {
      throw new StaleBindingError(
        'The OpenSpec response belongs to a workspace this panel already left.',
      )
    }
    return
  }
  const binding = { workspace, ...(version === undefined ? {} : { version }) }
  if (current !== undefined && current !== workspace) {
    bindingGenerations.set(sessionId, generation + 1)
    sessionBindings.set(sessionId, binding)
    notifyBinding({ kind: 'rebound', sessionId })
    return
  }
  sessionBindings.set(sessionId, binding)
  notifyBinding({ kind: 'confirmed', sessionId })
}

/**
 * The session's current root no longer matches the binding this panel painted
 * (the Host refused a write for another workspace): drop the permission and
 * every mounted view before the next read confirms the real root.
 */
export function rebindSession(sessionId: string): void {
  bindingGenerations.set(sessionId, bindingGeneration(sessionId) + 1)
  sessionBindings.delete(sessionId)
  notifyBinding({ kind: 'rebound', sessionId })
}

/**
 * One panel read. The Host returns `{ error }` for every failure, exactly like
 * the change-list route, so the message reaches the panel unchanged.
 * A response that carries the Host-issued workspace identity records it and the
 * value under that identity; a path or session id never establishes either.
 * A response that belongs to a binding this page already left is discarded, and
 * one older than a write this page saw is read again instead of painted.
 */
async function request<T>(
  sessionId: string,
  view: ReadView,
  item: string,
  archived: boolean,
  path: string,
  failure: string,
  notUnderstood: string,
  decode: (body: Record<string, unknown>) => T | undefined,
  store = true,
  stale?: { readonly version: number; readonly count: number },
): Promise<T> {
  const generation = bindingGeneration(sessionId)
  // Only a connection that holds this session may grant paint permission; a
  // other check that starts while the panel is closed may not.
  const heldAtStart = sessionHeld(sessionId)
  const response = await fetch(path, {
    headers: { accept: 'application/json' },
    credentials: 'same-origin',
  })
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as
      | { error?: unknown; code?: unknown }
      | undefined
    const message =
      typeof body?.error === 'string' ? body.error : `${failure} (${String(response.status)}).`
    if (response.status === 400 && isSessionLoss(message, body)) {
      if (bindingGeneration(sessionId) !== generation) throw new StaleBindingError(message)
      loseBinding(sessionId, message)
      throw new SessionLostError(message)
    }
    if (isRootLoss(message, body)) {
      // A late root refusal belongs to a connection the panel already left.
      if (bindingGeneration(sessionId) !== generation) throw new StaleBindingError(message)
      loseBinding(sessionId, message)
      throw new SessionLostError(message)
    }
    if (response.status === 400 && body?.code === 'absent') {
      if (bindingGeneration(sessionId) !== generation) throw new StaleBindingError(message)
      throw new AbsentItemError(message)
    }
    throw new Error(message)
  }
  const body: unknown = await response.json()
  const value = isRecord(body) ? decode(body) : undefined
  if (value === undefined) throw new Error(notUnderstood)
  if (!isRecord(body)) return value
  const workspace = typeof body.workspace === 'string' ? body.workspace : undefined
  const version = integer(body.version)
  if (workspace === undefined) return value
  applyBinding(sessionId, generation, workspace, version, heldAtStart)
  const knownVersion = workspaceVersions.get(workspace)
  if (version !== undefined && knownVersion !== undefined && version < knownVersion) {
    // A write this page saw already superseded this completion. One re-read can
    // catch up; a Host that keeps returning an older version would otherwise
    // recurse forever, so the retry stops once the version fails to advance.
    if (stale !== undefined && (version <= stale.version || stale.count >= 2)) {
      throw new Error(
        `${failure}: the Host kept returning an older workspace version than this page already saw.`,
      )
    }
    return request(sessionId, view, item, archived, path, failure, notUnderstood, decode, store, {
      version,
      count: (stale?.count ?? 0) + 1,
    })
  }
  if (version !== undefined && (knownVersion === undefined || version > knownVersion)) {
    workspaceVersions.set(workspace, version)
  }
  if (store) lastReads.set(readKey(workspace, view, item, archived), value)
  return value
}

/** Read the workspace's active changes; the archive and Specs totals may be pending. */
export async function requestChangeList(
  sessionId: string,
  fresh: ReadFreshness = false,
): Promise<ChangeListResponse> {
  return request(
    sessionId,
    'changes',
    '',
    false,
    `${CHANGES_PATH}?session=${encodeURIComponent(sessionId)}&active=1${freshness(sessionId, fresh)}`,
    'The OpenSpec change list request failed',
    'The OpenSpec change list response was not understood.',
    decodeChangeList,
  )
}

/** Read the requesting session's OpenSpec flow, bound change, review and verification facts. */
export async function requestLifeLine(
  sessionId: string,
  fresh: ReadFreshness = false,
): Promise<LifeLineResponse> {
  return request(
    sessionId,
    'changes',
    '',
    false,
    `${CHANGES_PATH}?session=${encodeURIComponent(sessionId)}&life=1${freshness(sessionId, fresh)}`,
    'The OpenSpec life line request failed',
    'The OpenSpec life line response was not understood.',
    (body) => {
      if (!isRecord(body.session)) return undefined
      const session = body.session as unknown as LifeLineSession
      if (typeof session.specFlow !== 'boolean') return undefined
      return {
        session,
        ...(typeof body.workspace === 'string' ? { workspace: body.workspace } : {}),
        ...(typeof body.version === 'number' ? { version: body.version } : {}),
      }
    },
    false,
  )
}

/** Session review overlay actions offered by the panel and life line. */
export type ReviewAction = 'cancel-review' | 'discuss-draft' | 'retry-review'

/** Ask the Host to apply one session-scoped review overlay transition. */
export async function requestReviewAction(
  sessionId: string,
  name: string,
  action: ReviewAction,
): Promise<SessionReviewOverlay | undefined> {
  const response = await fetch(`${CHANGES_PATH}?session=${encodeURIComponent(sessionId)}`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ name, action }),
  })
  const body = (await response.json().catch(() => undefined)) as
    | { error?: unknown; overlay?: unknown }
    | undefined
  if (!response.ok) {
    throw new Error(
      typeof body?.error === 'string'
        ? body.error
        : `The OpenSpec review action failed (${String(response.status)}).`,
    )
  }
  return typeof body?.overlay === 'string' ? (body.overlay as SessionReviewOverlay) : undefined
}

/** Read one segment total; each family is counted and fails on its own. */
export async function requestTotalSegment(
  sessionId: string,
  segment: TotalsSegment,
  fresh: ReadFreshness = false,
): Promise<CountsResponse> {
  return request(
    sessionId,
    'changes',
    '',
    false,
    `${CHANGES_PATH}?session=${encodeURIComponent(sessionId)}&totals=1&segment=${segment}${freshness(sessionId, fresh)}`,
    'The OpenSpec totals request failed',
    'The OpenSpec totals response was not understood.',
    decodeCountsResponse,
    false,
  )
}

/** Read the bounded archive preview the empty Changes view shows after paint. */
export async function requestPreview(
  sessionId: string,
  fresh: ReadFreshness = false,
): Promise<ChangeListResponse> {
  return request(
    sessionId,
    'changes',
    '',
    false,
    `${CHANGES_PATH}?session=${encodeURIComponent(sessionId)}&preview=1${freshness(sessionId, fresh)}`,
    'The OpenSpec archive preview request failed',
    'The OpenSpec archive preview response was not understood.',
    decodeChangeList,
    false,
  )
}

/** Read the archived change cards when the Archive segment opens. */
export async function requestArchiveList(
  sessionId: string,
  fresh: ReadFreshness = false,
): Promise<ChangeListResponse> {
  return request(
    sessionId,
    'archive',
    '',
    false,
    `${CHANGES_PATH}?session=${encodeURIComponent(sessionId)}&archive=1${freshness(sessionId, fresh)}`,
    'The OpenSpec archive request failed',
    'The OpenSpec archive response was not understood.',
    decodeChangeList,
  )
}

/**
 * Read one change's artifact bodies, delta specs, and progress.
 * @param archived - resolve the name against the archive family only.
 */
export async function requestChange(
  sessionId: string,
  name: string,
  archived = false,
  fresh: ReadFreshness = false,
): Promise<ChangeDetail> {
  return request(
    sessionId,
    'change',
    name,
    archived,
    `${CHANGE_PATH}?session=${encodeURIComponent(sessionId)}&name=${encodeURIComponent(name)}${
      archived ? '&archived=1' : ''
    }${freshness(sessionId, fresh)}`,
    'The OpenSpec change request failed',
    'The OpenSpec change response was not understood.',
    (body) => decodeChangeDetail(body.change),
  )
}

/** Read a change's header and one artifact body before its named readers. */
export async function requestChangeFast(
  sessionId: string,
  name: string,
  archived = false,
  fresh: ReadFreshness = false,
  artifact?: ArtifactKind | 'auto',
): Promise<ChangeHeaderResponse> {
  return request(
    sessionId,
    'change',
    name,
    archived,
    `${CHANGE_PATH}?session=${encodeURIComponent(sessionId)}&name=${encodeURIComponent(name)}${
      archived ? '&archived=1' : ''
    }&fast=1${artifact === undefined ? '' : `&artifact=${artifact}`}${freshness(sessionId, fresh)}`,
    'The OpenSpec change request failed',
    'The OpenSpec change response was not understood.',
    (body) => {
      const change = decodeChangeDetail(body.change)
      if (change === undefined) return undefined
      const pending = decodePendingReads(body.pending)
      const workspace = typeof body.workspace === 'string' ? body.workspace : undefined
      const version = integer(body.version)
      // The change carries its binding so retained parts can be matched to it.
      const bound: ChangeDetail = {
        ...(pending.length === 0 ? change : { ...change, pending }),
        ...(workspace === undefined ? {} : { workspace }),
        ...(version === undefined ? {} : { version }),
      }
      return {
        change: bound,
        pending,
        ...(body.parts === true ? { parts: true } : {}),
        ...(workspace === undefined ? {} : { workspace }),
        ...(version === undefined ? {} : { version }),
      }
    },
    false,
  )
}

/** Read the delta, task-file and commit parts of an opened change. */
export async function requestChangeRest(
  sessionId: string,
  name: string,
  archived = false,
): Promise<ChangeExtraResponse> {
  return request(
    sessionId,
    'change',
    name,
    archived,
    `${CHANGE_PATH}?session=${encodeURIComponent(sessionId)}&name=${encodeURIComponent(name)}${
      archived ? '&archived=1' : ''
    }&rest=1`,
    'The OpenSpec change request failed',
    'The OpenSpec change response was not understood.',
    (body) => {
      const extra = decodeChangeExtra(body)
      if (extra === undefined) return undefined
      const workspace = typeof body.workspace === 'string' ? body.workspace : undefined
      const version = integer(body.version)
      return {
        extra,
        ...(workspace === undefined ? {} : { workspace }),
        ...(version === undefined ? {} : { version }),
      }
    },
    false,
  )
}

/** One named change-part URL: the same route with the part selector. */
function changePartPath(
  sessionId: string,
  name: string,
  archived: boolean,
  part: 'bodies' | 'deltas' | 'tasks' | 'commit' | 'progress',
  fresh: ReadFreshness = false,
): string {
  return `${CHANGE_PATH}?session=${encodeURIComponent(sessionId)}&name=${encodeURIComponent(name)}${
    archived ? '&archived=1' : ''
  }&part=${part}${freshness(sessionId, fresh)}`
}

/** Read the artifact bodies a change header deferred. */
export async function requestChangeBodies(
  sessionId: string,
  name: string,
  archived = false,
  fresh: ReadFreshness = false,
): Promise<PartRead<ChangeBodies>> {
  return request(
    sessionId,
    'change',
    name,
    archived,
    changePartPath(sessionId, name, archived, 'bodies', fresh),
    'The OpenSpec change bodies request failed',
    'The OpenSpec change bodies response was not understood.',
    (body) => {
      const bodies = decodeChangeBodies(body)
      if (bodies === undefined) return undefined
      const workspace = typeof body.workspace === 'string' ? body.workspace : undefined
      const version = integer(body.version)
      return {
        value: bodies,
        ...(workspace === undefined ? {} : { workspace }),
        ...(version === undefined ? {} : { version }),
      }
    },
    false,
  )
}

/** Read the structured deltas of an opened change. */
export async function requestChangeDeltas(
  sessionId: string,
  name: string,
  archived = false,
  fresh: ReadFreshness = false,
): Promise<PartRead<readonly Delta[]>> {
  return request(
    sessionId,
    'change',
    name,
    archived,
    changePartPath(sessionId, name, archived, 'deltas', fresh),
    'The OpenSpec change deltas request failed',
    'The OpenSpec change deltas response was not understood.',
    (body) => {
      const deltas = decodeDeltas(body.deltas)
      if (deltas === undefined) return undefined
      const workspace = typeof body.workspace === 'string' ? body.workspace : undefined
      const version = integer(body.version)
      return {
        value: deltas,
        ...(workspace === undefined ? {} : { workspace }),
        ...(version === undefined ? {} : { version }),
      }
    },
    false,
  )
}

/** Read the task files of an opened change, with their modification times. */
export async function requestChangeTasks(
  sessionId: string,
  name: string,
  archived = false,
  fresh: ReadFreshness = false,
): Promise<PartRead<readonly TaskFile[]>> {
  return request(
    sessionId,
    'change',
    name,
    archived,
    changePartPath(sessionId, name, archived, 'tasks', fresh),
    'The OpenSpec change task files request failed',
    'The OpenSpec change task files response was not understood.',
    (body) => {
      const taskFiles = decodeTaskFiles(body.taskFiles)
      if (taskFiles === undefined) return undefined
      const workspace = typeof body.workspace === 'string' ? body.workspace : undefined
      const version = integer(body.version)
      return {
        value: taskFiles,
        ...(workspace === undefined ? {} : { workspace }),
        ...(version === undefined ? {} : { version }),
      }
    },
    false,
  )
}

/** Read one change's commit fact. */
export async function requestChangeCommit(
  sessionId: string,
  name: string,
  archived = false,
  fresh: ReadFreshness = false,
): Promise<PartRead<CommitFact | null>> {
  return request(
    sessionId,
    'change',
    name,
    archived,
    changePartPath(sessionId, name, archived, 'commit', fresh),
    'The OpenSpec change commit request failed',
    'The OpenSpec change commit response was not understood.',
    (body) => {
      const commit = body.commit === undefined ? null : decodeCommit(body.commit)
      if (commit === undefined) return undefined
      const workspace = typeof body.workspace === 'string' ? body.workspace : undefined
      const version = integer(body.version)
      return {
        value: commit,
        ...(workspace === undefined ? {} : { workspace }),
        ...(version === undefined ? {} : { version }),
      }
    },
    false,
  )
}

/** Read one change's Active CLI progress after its known text has painted. */
export async function requestChangeProgress(
  sessionId: string,
  name: string,
  archived = false,
  fresh: ReadFreshness = false,
): Promise<PartRead<ChangeCliProgress>> {
  return request(
    sessionId,
    'change',
    name,
    archived,
    changePartPath(sessionId, name, archived, 'progress', fresh),
    'The OpenSpec change progress request failed',
    'The OpenSpec change progress response was not understood.',
    (body) => {
      if (!isRecord(body.progress)) return undefined
      const progress = body.progress
      if (typeof progress.status !== 'string') return undefined
      const completedTasks = integer(progress.completedTasks)
      const totalTasks = integer(progress.totalTasks)
      if (completedTasks === undefined || totalTasks === undefined) return undefined
      const phase = decodePhase(progress.phase)
      const workspace = typeof body.workspace === 'string' ? body.workspace : undefined
      const version = integer(body.version)
      return {
        value: {
          status: progress.status,
          completedTasks,
          totalTasks,
          ...(phase === undefined ? {} : { phase }),
        },
        ...(workspace === undefined ? {} : { workspace }),
        ...(version === undefined ? {} : { version }),
      }
    },
    false,
  )
}

/** Decode one affected active row; a missing row is a membership change. */
export function decodeActiveRow(body: Record<string, unknown>): ActiveRowResponse | undefined {
  const raw = body.row
  const row = raw === null || raw === undefined ? null : decodeChangeRow(raw)
  if (raw !== null && raw !== undefined && row === undefined) return undefined
  const workspace = typeof body.workspace === 'string' ? body.workspace : undefined
  const version = integer(body.version)
  return {
    row: row ?? null,
    ...(workspace === undefined ? {} : { workspace }),
    ...(version === undefined ? {} : { version }),
  }
}

/** Read the one active row a saved file affects. */
export async function requestActiveRow(
  sessionId: string,
  name: string,
  fresh: ReadFreshness = false,
): Promise<ActiveRowResponse> {
  return request(
    sessionId,
    'changes',
    name,
    false,
    `${CHANGES_PATH}?session=${encodeURIComponent(sessionId)}&row=${encodeURIComponent(name)}${freshness(sessionId, fresh)}`,
    'The OpenSpec change row request failed',
    'The OpenSpec change row response was not understood.',
    decodeActiveRow,
    false,
  )
}

/** Read the workspace's capability inventory and the binding it confirmed. */
export async function requestCapabilities(
  sessionId: string,
  fresh: ReadFreshness = false,
): Promise<CapabilityInventory> {
  return request(
    sessionId,
    'specs',
    '',
    false,
    `${SPECS_PATH}?session=${encodeURIComponent(sessionId)}${freshness(sessionId, fresh)}`,
    'The OpenSpec capability list request failed',
    'The OpenSpec capability list response was not understood.',
    (body) => {
      const capabilities = decodeCapabilityRows(body.capabilities)
      if (capabilities === undefined) return undefined
      const workspace = typeof body.workspace === 'string' ? body.workspace : undefined
      const version = integer(body.version)
      return {
        capabilities,
        ...(workspace === undefined ? {} : { workspace }),
        ...(version === undefined ? {} : { version }),
      }
    },
  )
}

/** Read one accepted capability spec. */
export async function requestCapability(
  sessionId: string,
  id: string,
  fresh: ReadFreshness = false,
): Promise<CapabilityDetail> {
  return request(
    sessionId,
    'capability',
    id,
    false,
    `${SPECS_PATH}?session=${encodeURIComponent(sessionId)}&id=${encodeURIComponent(id)}${freshness(sessionId, fresh)}`,
    'The OpenSpec capability request failed',
    'The OpenSpec capability response was not understood.',
    (body) => decodeCapabilityDetail(body.capability),
  )
}

/** Read a capability's accepted body before its requirements and history. */
export async function requestCapabilityFast(
  sessionId: string,
  id: string,
  fresh: ReadFreshness = false,
): Promise<CapabilityHeaderResponse> {
  return request(
    sessionId,
    'capability',
    id,
    false,
    `${SPECS_PATH}?session=${encodeURIComponent(sessionId)}&id=${encodeURIComponent(id)}&fast=1${freshness(sessionId, fresh)}`,
    'The OpenSpec capability request failed',
    'The OpenSpec capability response was not understood.',
    (body) => {
      const capability = decodeCapabilityDetail(body.capability)
      if (capability === undefined) return undefined
      const pending = decodePendingReads(body.pending)
      const workspace = typeof body.workspace === 'string' ? body.workspace : undefined
      const version = integer(body.version)
      // The accepted body carries its binding so retained parts can be matched
      // to it: a same-named spec of another workspace is not this one.
      const bound: CapabilityDetail = {
        ...(pending.length === 0 ? capability : { ...capability, pending }),
        ...(workspace === undefined ? {} : { workspace }),
        ...(version === undefined ? {} : { version }),
      }
      return {
        capability: bound,
        pending,
        ...(workspace === undefined ? {} : { workspace }),
        ...(version === undefined ? {} : { version }),
      }
    },
    false,
  )
}

/** Read the requirements, history and provenance of an opened capability. */
export async function requestCapabilityRest(
  sessionId: string,
  id: string,
): Promise<CapabilityExtraResponse> {
  return request(
    sessionId,
    'capability',
    id,
    false,
    `${SPECS_PATH}?session=${encodeURIComponent(sessionId)}&id=${encodeURIComponent(id)}&rest=1`,
    'The OpenSpec capability request failed',
    'The OpenSpec capability response was not understood.',
    (body) => {
      const extra = decodeCapabilityExtra(body)
      if (extra === undefined) return undefined
      const workspace = typeof body.workspace === 'string' ? body.workspace : undefined
      const version = integer(body.version)
      return {
        extra,
        ...(workspace === undefined ? {} : { workspace }),
        ...(version === undefined ? {} : { version }),
      }
    },
    false,
  )
}

/** Read names a fast response still waits for; never a path or URL. */
export function decodePendingReads(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is string => typeof entry === 'string')
}

/**
 * Archive one completed change. The preceding click is the user's
 * authorization; the Host verifies it and runs the CLI. The body also names the
 * workspace whose card the click came from, so a click on a card painted from a
 * root the session has since left is refused instead of archiving a same-named
 * change elsewhere. Returns the archived name the CLI reports when the Host
 * could identify the new row, and the real workspace version the write produced
 * so this page neither invents one nor overwrites the pre-archive rows.
 */
export async function requestArchive(
  sessionId: string,
  name: string,
  workspace?: string,
): Promise<{ readonly name?: string; readonly version?: number }> {
  const generation = bindingGeneration(sessionId)
  const response = await fetch(ARCHIVE_PATH, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({
      session: sessionId,
      name,
      ...(workspace === undefined ? {} : { workspace }),
    }),
  })
  const body: unknown = await response.json().catch(() => undefined)
  if (!response.ok) {
    const record = isRecord(body) ? body : undefined
    const error =
      record !== undefined && typeof record.error === 'string' ? record.error : undefined
    const message = error ?? `The OpenSpec archive request failed (${String(response.status)}).`
    if (response.status === 400 && isSessionLoss(message, record)) {
      if (bindingGeneration(sessionId) !== generation) throw new StaleBindingError(message)
      loseBinding(sessionId, message)
      throw new SessionLostError(message)
    }
    if (isRootLoss(message, record)) {
      if (bindingGeneration(sessionId) !== generation) throw new StaleBindingError(message)
      loseBinding(sessionId, message)
      throw new SessionLostError(message)
    }
    if (record?.code === 'workspace') {
      // The card belongs to a root the session already left: this page painted
      // a stale binding, and every view of it must clear before the next read.
      if (bindingGeneration(sessionId) !== generation) throw new StaleBindingError(message)
      rebindSession(sessionId)
      throw new StaleBindingError(message)
    }
    if (response.status === 409 && record?.code === 'absent') {
      if (bindingGeneration(sessionId) !== generation) throw new StaleBindingError(message)
      throw new AbsentItemError(message)
    }
    throw new Error(message)
  }
  if (!isRecord(body) || body.ok !== true) {
    throw new Error('The OpenSpec archive response was not understood.')
  }
  const version = integer(body.version)
  // The write advanced the workspace version for every session: this page's
  // snapshots of that workspace must not paint the pre-archive rows again, and
  // every mounted view of that workspace must re-read its own data.
  const affected = workspace ?? workspaceOf(sessionId)
  if (affected !== undefined) invalidateWorkspaceReads(affected, version)
  notifyBinding({
    kind: 'invalidated',
    sessionId,
    ...(affected === undefined ? {} : { workspace: affected }),
    ...(version === undefined ? {} : { version }),
  })
  if (body.name === undefined) return version === undefined ? {} : { version }
  if (typeof body.name !== 'string' || body.name === '') {
    throw new Error('The OpenSpec archive response was not understood.')
  }
  return version === undefined ? { name: body.name } : { name: body.name, version }
}
