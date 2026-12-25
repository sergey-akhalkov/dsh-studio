import { mkdir, mkdtemp, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { CHANGE_NAME } from './command-parse.js'
import {
  cleanTransitionWorktreeCurrent,
  currentSpecDigest,
  integrationWorkspaceError,
  MAX_REVIEW_RECORD_BYTES,
  readWorkspaceFile,
  reviewedDigestError,
  reviewedRevisionError,
  scopedCurrentWorktreeDigest,
  verifyEvidence,
  workspaceFilePresence,
} from './evidence.js'
import {
  automaticMergeOutcome,
  automaticMergeTree,
  commitChanges,
  commitIdentity,
  defaultGit,
  firstParentCommits,
  GitError,
  type GitRunner,
  isAncestor,
  readBlob,
  resolveCommit,
  treeBlobs,
  unmergedPaths,
} from './git.js'
import {
  archivedChangeReadiness,
  evaluateIntegrationReadiness,
  type IntegrationLaneDelivery,
} from './integration-readiness.js'
import { bindingAcceptsProvider, reviewerBinding } from './parity.js'
import { localRecordError } from './projection.js'
import { pendingRollbackBlocks } from './publication-journal.js'
import { concentratedClassSuffix, isTerminalReviewRecord } from './review.js'
import { FINDINGS_REPAIR_GUIDANCE } from './review-guidance.js'
import { isCyberPolicyRecord } from './review-policy.js'
import type { ReviewLiveEntry, ReviewSettledEntry } from './review-status.js'
import {
  declaresSkipSpecsText,
  deriveExpectedConformance,
  integrationConformanceLedgerDetail,
  integrationConformanceRecordError,
  normalizeBlock,
  parseDelta,
  parseSpec,
} from './spec-conformance.js'

/**
 * The durable merge state and the managed change-merge decision. The state is a
 * workspace-local companion record beside the integration review record: it
 * names the last attempted branch/base pair, keeps an outstanding conflict
 * obligation across restart, and never grants merge permission by itself. The
 * authorization is fail-closed and is valid only for the immediately following
 * managed operation against the checked pair.
 */

/* ------------------------------------------------------------------ */
/* the durable merge state                                             */
/* ------------------------------------------------------------------ */

export const MERGE_STATE_VERSION = 1

export type MergeStateStatus = 'ready' | 'review-required'

/** The identity of one conflict: the attempted branch head and base head. */
export interface MergeConflictIdentity {
  readonly baseHead: string
  readonly branchHead: string
}

/** The version-one merge state a managed integration attempt persists. */
export interface MergeState {
  readonly version: 1
  readonly baseRef: string
  readonly baseHead: string
  readonly branchHead: string
  readonly state: MergeStateStatus
  readonly conflictAt?: MergeConflictIdentity
}

/** The review record's binding of one covering verdict to a conflict resolution. */
export interface MergeResolutionRevision {
  readonly head: string
  readonly conflictAt: MergeConflictIdentity
}

export type MergeStateRead =
  | { readonly ok: true; readonly state?: MergeState }
  | { readonly ok: false; readonly reason: string }

export type MergeStateWrite =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string }

export type MergeStateUpdate =
  | { readonly ok: true; readonly changed: boolean }
  | { readonly ok: false; readonly reason: string }

const STATE_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u
const BASE_REF = /^[A-Za-z0-9][A-Za-z0-9._/:+-]*$/u
const STATE_KEYS = new Set(['version', 'baseRef', 'baseHead', 'branchHead', 'state', 'conflictAt'])
const CONFLICT_KEYS = new Set(['baseHead', 'branchHead'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function conflictIdentityOf(value: unknown): MergeConflictIdentity | undefined {
  if (!isRecord(value)) return undefined
  for (const key of Object.keys(value)) {
    if (!CONFLICT_KEYS.has(key)) return undefined
  }
  if (
    typeof value.baseHead !== 'string' ||
    typeof value.branchHead !== 'string' ||
    !STATE_ID.test(value.baseHead) ||
    !STATE_ID.test(value.branchHead)
  ) {
    return undefined
  }
  return { baseHead: value.baseHead, branchHead: value.branchHead }
}

/** The version-one record's bounded shape; a malformed or foreign record fails. */
function mergeStateError(value: unknown): string | undefined {
  if (!isRecord(value)) return 'the merge state is not a JSON object'
  for (const key of Object.keys(value)) {
    if (!STATE_KEYS.has(key)) return `the merge state has an unknown field "${key}"`
  }
  if (value.version !== MERGE_STATE_VERSION) {
    return `the merge state version is ${String(value.version)}, not ${String(MERGE_STATE_VERSION)}`
  }
  if (typeof value.baseRef !== 'string' || !BASE_REF.test(value.baseRef)) {
    return 'the merge state baseRef must be a clean reference'
  }
  if (typeof value.baseHead !== 'string' || !STATE_ID.test(value.baseHead)) {
    return 'the merge state baseHead must be a commit id'
  }
  if (typeof value.branchHead !== 'string' || !STATE_ID.test(value.branchHead)) {
    return 'the merge state branchHead must be a commit id'
  }
  if (value.state !== 'ready' && value.state !== 'review-required') {
    return 'the merge state state must be "ready" or "review-required"'
  }
  if (value.state === 'review-required') {
    return value.conflictAt === undefined || conflictIdentityOf(value.conflictAt) === undefined
      ? 'a review-required merge state needs a conflict identity'
      : undefined
  }
  return value.conflictAt === undefined
    ? undefined
    : 'a ready merge state must not carry a conflict identity'
}

/** The workspace-relative merge state path for one change. */
export function mergeStatePath(change: string): string {
  return `.dsh/workflows/records/integration-review/${change}/merge.json`
}

/** The durable witness that a merge attempt was established for this change. */
export function mergeAttemptPath(change: string): string {
  return `.dsh/workflows/records/integration-review/${change}/merge-attempt.json`
}

/** Read the merge state; a missing record is the valid initial condition. */
export async function readMergeState(workspace: string, change: string): Promise<MergeStateRead> {
  if (!CHANGE_NAME.test(change)) {
    return { ok: false, reason: `"${change.slice(0, 60)}" is not a valid change name` }
  }
  const path = mergeStatePath(change)
  const presence = await workspaceFilePresence(workspace, path)
  if (presence === 'absent') {
    const attempt = await workspaceFilePresence(workspace, mergeAttemptPath(change))
    return attempt === 'absent'
      ? { ok: true }
      : {
          ok: false,
          reason: `the merge state "${path}" is missing for an established integration attempt`,
        }
  }
  const read =
    presence === 'present'
      ? await readWorkspaceFile(workspace, path, MAX_REVIEW_RECORD_BYTES)
      : undefined
  if (read === undefined) {
    return { ok: false, reason: `the merge state "${path}" is unreadable` }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(read.text)
  } catch {
    return { ok: false, reason: `the merge state "${path}" is not valid JSON` }
  }
  const invalid = mergeStateError(parsed)
  if (invalid !== undefined) {
    return { ok: false, reason: `the merge state "${path}" is invalid: ${invalid}` }
  }
  return { ok: true, state: parsed as MergeState }
}

/** Write one merge state atomically: a temp file beside it, then a rename. */
export async function writeMergeState(
  workspace: string,
  change: string,
  state: MergeState,
): Promise<MergeStateWrite> {
  if (!CHANGE_NAME.test(change)) {
    return { ok: false, reason: `"${change.slice(0, 60)}" is not a valid change name` }
  }
  const invalid = mergeStateError(state)
  if (invalid !== undefined) return { ok: false, reason: invalid }
  const file = join(workspace, ...mergeStatePath(change).split('/'))
  const witness = join(workspace, ...mergeAttemptPath(change).split('/'))
  const stamp = `${String(process.pid)}-${String(Date.now())}`
  const temporary = `${file}.${stamp}.tmp`
  const temporaryWitness = `${witness}.${stamp}.tmp`
  try {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(
      temporaryWitness,
      `${JSON.stringify({
        version: 1,
        change,
        baseRef: state.baseRef,
        baseHead: state.baseHead,
        branchHead: state.branchHead,
      })}\n`,
      'utf8',
    )
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    await rename(temporaryWitness, witness)
    await rename(temporary, file)
    return { ok: true }
  } catch (error) {
    await unlink(temporary).catch(() => undefined)
    await unlink(temporaryWitness).catch(() => undefined)
    return {
      ok: false,
      reason: `the merge state could not be written: ${
        error instanceof Error ? error.message : String(error)
      }`,
    }
  }
}

/**
 * One serialized update per workspace and change. A read-modify-write never
 * interleaves with a competing update of the same record; a failure of one
 * update never blocks the next one.
 */
const mergeStateQueues = new Map<string, Promise<unknown>>()

function serialized<T>(key: string, run: () => Promise<T>): Promise<T> {
  const previous = mergeStateQueues.get(key) ?? Promise.resolve()
  const next = previous.then(run, run)
  mergeStateQueues.set(
    key,
    next.catch(() => undefined),
  )
  return next
}

/**
 * Read, update, and write one change's merge state under the per-change lock.
 * Returning undefined writes nothing.
 */
export async function updateMergeState(
  workspace: string,
  change: string,
  update: (current: MergeState | undefined) => MergeState | undefined,
): Promise<MergeStateUpdate> {
  return await serialized(`${workspace}\u0000${change}`, async () => {
    const read = await readMergeState(workspace, change)
    if (!read.ok) return read
    const next = update(read.state)
    if (next === undefined) return { ok: true, changed: false }
    const written = await writeMergeState(workspace, change, next)
    return written.ok ? { ok: true, changed: true } : written
  })
}

async function currentConflictCoverageError(
  workspace: string,
  change: string,
  record: Record<string, unknown>,
  state: MergeState,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (state.state !== 'review-required') return undefined
  const conflict = state.conflictAt
  if (conflict === undefined)
    return 'the merge state is review-required without a conflict identity'
  const resolution = isRecord(record.resolutionRevision) ? record.resolutionRevision : undefined
  const identity =
    resolution !== undefined && isRecord(resolution.conflictAt)
      ? conflictIdentityOf(resolution.conflictAt)
      : undefined
  if (
    resolution === undefined ||
    identity === undefined ||
    identity.baseHead !== conflict.baseHead ||
    identity.branchHead !== conflict.branchHead
  ) {
    return 'the current integration PASS does not cover the recorded conflict resolution'
  }
  const head = typeof resolution.head === 'string' ? resolution.head : undefined
  if (head === undefined || !STATE_ID.test(head) || record.reviewedHead !== head) {
    return 'the current integration PASS does not bind its reviewed revision to the resolution'
  }
  const current = await resolveCommit(workspace, 'HEAD', runGit, signal)
  if (current === undefined) return 'the change branch head cannot be read'
  const attempted = await isAncestor(workspace, head, current, runGit, signal)
  if (attempted !== true) {
    return 'the reviewed resolution commit is not contained in the current change branch'
  }
  const unresolved = await mergeResolutionError({ workspace, state, head: current }, runGit, signal)
  if (unresolved !== undefined) return unresolved
  const evidence = await verifyEvidence(
    {
      kind: 'record',
      rule: INTEGRATION_RECORD,
      change: '{name}',
      phase: 'integration',
      scope: 'whole',
      verdict: 'PASS',
      digest: 'current-worktree',
      path: `.dsh/workflows/records/${INTEGRATION_RECORD}/{name}/integration.json`,
    },
    { workspace, values: { name: change }, runGit },
  )
  if (!evidence.ok) {
    const clean = await verifyCleanIntegrationCoverage({
      workspace,
      change,
      record,
      runGit,
      ...(signal === undefined ? {} : { signal }),
    })
    if (!clean.ok)
      return `the reviewed inputs are not current: ${clean.detail ?? evidence.failure.detail}`
  }
  return undefined
}

/**
 * Read-only conflict coverage: whether the outstanding obligation still exists
 * and whether the current integration PASS covers it. Never writes the state.
 */
export async function conflictObligationStatus(input: {
  readonly workspace: string
  readonly change: string
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}): Promise<{
  readonly conflict: boolean
  readonly covered: boolean
  readonly reason?: string
}> {
  const runGit = input.runGit ?? defaultGit
  if (!CHANGE_NAME.test(input.change)) return { conflict: false, covered: false }
  const read = await readMergeState(input.workspace, input.change)
  if (!read.ok) return { conflict: false, covered: false, reason: read.reason }
  if (read.state?.state !== 'review-required') return { conflict: false, covered: true }
  const recordRead = await integrationRecord(input.workspace, input.change)
  if (recordRead.record === undefined || recordRead.record.verdict !== 'PASS') {
    return {
      conflict: true,
      covered: false,
      ...(recordRead.error === undefined ? {} : { reason: recordRead.error }),
    }
  }
  const binding = integrationBindingError(recordRead.record, input.workspace)
  if (binding !== undefined) return { conflict: true, covered: false, reason: binding }
  const coverage = await currentConflictCoverageError(
    input.workspace,
    input.change,
    recordRead.record,
    read.state,
    runGit,
    input.signal,
  )
  return coverage === undefined
    ? { conflict: true, covered: true }
    : { conflict: true, covered: false, reason: coverage }
}

/** A conflict obligation proven current by preparation, ready for the locked write. */
export interface PreparedConflictObligation {
  readonly workspace: string
  readonly change: string
  readonly conflictAt: MergeConflictIdentity
}

/**
 * Read-only conflict coverage check: computes the plan to clear the obligation
 * without writing the merge state. The caller commits under `commitConflictObligation`.
 */
export async function prepareConflictObligation(input: {
  readonly workspace: string
  readonly change: string
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}): Promise<{ readonly plan?: PreparedConflictObligation; readonly reason?: string }> {
  const runGit = input.runGit ?? defaultGit
  if (!CHANGE_NAME.test(input.change)) return {}
  const read = await readMergeState(input.workspace, input.change)
  if (!read.ok) return { reason: read.reason }
  if (read.state?.state !== 'review-required' || read.state.conflictAt === undefined) return {}
  const status = await conflictObligationStatus({
    workspace: input.workspace,
    change: input.change,
    runGit,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (!status.covered) return status.reason === undefined ? {} : { reason: status.reason }
  return {
    plan: {
      workspace: input.workspace,
      change: input.change,
      conflictAt: {
        baseHead: read.state.conflictAt.baseHead,
        branchHead: read.state.conflictAt.branchHead,
      },
    },
  }
}

/**
 * Commit one prepared conflict clear under the serialized merge-state primitive.
 * A moved conflict identity or a state no longer awaiting review refuses the write.
 */
export async function commitConflictObligation(
  plan: PreparedConflictObligation,
): Promise<{ readonly cleared: boolean; readonly reason?: string }> {
  if (!CHANGE_NAME.test(plan.change)) return { cleared: false }
  return await serialized(`${plan.workspace}\u0000${plan.change}`, async () => {
    const latest = await readMergeState(plan.workspace, plan.change)
    if (!latest.ok) return { cleared: false, reason: latest.reason }
    if (latest.state?.state !== 'review-required') return { cleared: false }
    if (
      latest.state.conflictAt?.baseHead !== plan.conflictAt.baseHead ||
      latest.state.conflictAt?.branchHead !== plan.conflictAt.branchHead
    ) {
      return { cleared: false }
    }
    const written = await writeMergeState(plan.workspace, plan.change, {
      version: 1,
      baseRef: latest.state.baseRef,
      baseHead: latest.state.baseHead,
      branchHead: latest.state.branchHead,
      state: 'ready',
    })
    return written.ok ? { cleared: true } : { cleared: false, reason: written.reason }
  })
}

/**
 * Reconcile an outstanding conflict obligation against the authoritative
 * integration PASS. The state is cleared only when the PASS binds the exact
 * recorded conflict and resolved revision, covers the attempted pair, and the
 * reviewed inputs are still current; the check and write are serialized with
 * competing merge-state updates. Never clear on restart alone.
 */
export async function reconcileConflictObligation(input: {
  readonly workspace: string
  readonly change: string
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}): Promise<{ readonly cleared: boolean; readonly reason?: string }> {
  const prepared = await prepareConflictObligation(input)
  if (prepared.plan === undefined) {
    return {
      cleared: false,
      ...(prepared.reason === undefined ? {} : { reason: prepared.reason }),
    }
  }
  return await commitConflictObligation(prepared.plan)
}

/* ------------------------------------------------------------------ */
/* change directories and the archive transition                       */
/* ------------------------------------------------------------------ */

export interface ChangeDirectory {
  /** The workspace-relative active change directory, when it exists. */
  readonly active?: string
  /** The workspace-relative archived change directory, when exactly one matches. */
  readonly archived?: string
  /** The archived candidates when more than one matched. */
  readonly candidates?: readonly string[]
}

/** Resolve the change's active or archived directory in the workspace. */
export async function resolveChangeDirectory(
  workspace: string,
  change: string,
): Promise<ChangeDirectory> {
  if (!CHANGE_NAME.test(change)) return {}
  const active = `openspec/changes/${change}`
  try {
    if ((await stat(join(workspace, ...active.split('/')))).isDirectory()) return { active }
  } catch {
    // Not active; fall through to the archive directory.
  }
  let names: string[]
  try {
    names = await readdir(join(workspace, 'openspec', 'changes', 'archive'))
  } catch {
    return {}
  }
  const archivedName = new RegExp(`^\\d{4}-\\d{2}-\\d{2}-${change}$`, 'u')
  const matches = names.filter((name) => archivedName.test(name))
  if (matches.length === 1) return { archived: `openspec/changes/archive/${matches[0] ?? ''}` }
  return matches.length === 0
    ? {}
    : { candidates: matches.map((name) => `openspec/changes/archive/${name}`) }
}

type BlobMap = ReadonlyMap<string, string>

function blobMapOf(entries: readonly { readonly path: string; readonly blob: string }[]): BlobMap {
  return new Map(entries.map((entry) => [entry.path, entry.blob]))
}

function under(prefix: string, path: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`)
}

/** Changed change-artifact paths between two commits, excluding portable approvals. */
async function changedChangeArtifacts(
  workspace: string,
  change: string,
  from: string,
  to: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string[] | undefined> {
  try {
    const raw = (
      await runGit(
        ['diff', '--name-only', from, to, '--', `openspec/changes/${change}`],
        workspace,
        signal,
      )
    ).toString('utf8')
    return raw
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .filter((line) => !line.startsWith(`openspec/changes/${change}/reviews/`))
  } catch {
    return undefined
  }
}

/**
 * Apply one capability delta to its main spec the way the standard archive
 * synchronizes it: MODIFIED replaces the named requirement, REMOVED deletes it,
 * ADDED appends it, and the rest of the file is untouched. Undefined when the
 * main spec did not exist before the archive (a new capability).
 */
export function syncedSpec(main: string | undefined, delta: string): string | undefined {
  const requirements = parseDelta(delta)
  if (requirements === undefined) return undefined
  if (main === undefined) return undefined
  const parsed = parseSpec(main)
  const blocks = [...parsed.blocks]
  const find = (name: string): number => blocks.findIndex((block) => block.name === name)
  for (const block of requirements.get('MODIFIED') ?? []) {
    const index = find(block.name)
    if (index < 0) return undefined
    blocks[index] = block
  }
  for (const block of requirements.get('REMOVED') ?? []) {
    const index = find(block.name)
    if (index < 0) return undefined
    blocks.splice(index, 1)
  }
  for (const block of requirements.get('ADDED') ?? []) {
    if (find(block.name) >= 0) return undefined
    blocks.push(block)
  }
  const body = blocks.map((block) => block.text).join('\n\n')
  return parsed.preamble === '' ? body : `${parsed.preamble}\n\n${body}`
}

/** Compare a delta's requirements against a main spec created by the archive. */
export function newCapabilityMatches(delta: string, main: string): boolean {
  const requirements = parseDelta(delta)
  if (requirements === undefined) return false
  const parsed = parseSpec(main)
  const expected = [...(requirements.get('ADDED') ?? []), ...(requirements.get('MODIFIED') ?? [])]
  if (parsed.blocks.length !== expected.length) return false
  for (const block of expected) {
    const actual = parsed.blocks.find((entry) => entry.name === block.name)
    if (actual === undefined || actual.text !== block.text) return false
  }
  return true
}

export interface ArchiveTransitionInput {
  readonly workspace: string
  readonly change: string
  /** The reviewed active change commit. */
  readonly reviewedHead: string
  /** The commit that performed the standard archive. */
  readonly archivedHead: string
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}

export interface ArchiveTransition {
  readonly ok: true
  /** The workspace-relative archived change directory at `archivedHead`. */
  readonly archivedPath: string
}

export type ArchiveTransitionCheck =
  | ArchiveTransition
  | { readonly ok: false; readonly reason: string }

/**
 * Verify that `archivedHead` is exactly the standard archive of `reviewedHead`:
 * the active change directory moved to `openspec/changes/archive/<date>-<change>`
 * with identical content, the delta specs synchronized into their main specs,
 * and nothing else changed.
 */
export async function verifyArchiveTransition(
  input: ArchiveTransitionInput,
): Promise<ArchiveTransitionCheck> {
  const runGit = input.runGit ?? defaultGit
  const { workspace, change } = input
  if (!CHANGE_NAME.test(change)) {
    return { ok: false, reason: `"${change.slice(0, 60)}" is not a valid change name` }
  }
  const reviewed = await resolveCommit(workspace, input.reviewedHead, runGit, input.signal)
  const archived = await resolveCommit(workspace, input.archivedHead, runGit, input.signal)
  if (reviewed === undefined || archived === undefined) {
    return { ok: false, reason: 'the reviewed or archived commit cannot be resolved' }
  }
  const ancestor = await isAncestor(workspace, reviewed, archived, runGit, input.signal)
  if (ancestor !== true) {
    return { ok: false, reason: 'the reviewed commit is not contained in the archive commit' }
  }
  const changes = await commitChanges(workspace, reviewed, archived, runGit, input.signal)
  if (changes === undefined) {
    return { ok: false, reason: 'the archive commit cannot be compared with the reviewed commit' }
  }
  const active = `openspec/changes/${change}`
  const archivedName = new RegExp(`^\\d{4}-\\d{2}-\\d{2}-${change}$`, 'u')
  const archiveRoots = new Set<string>()
  for (const entry of changes) {
    if (entry.status !== 'A' || !entry.path.startsWith('openspec/changes/archive/')) continue
    const name = entry.path.slice('openspec/changes/archive/'.length).split('/')[0] ?? ''
    if (archivedName.test(name)) archiveRoots.add(name)
  }
  const archivedRoot =
    archiveRoots.size === 1 ? `openspec/changes/archive/${[...archiveRoots][0] ?? ''}` : undefined
  if (archivedRoot === undefined) {
    return {
      ok: false,
      reason:
        archiveRoots.size === 0
          ? 'the archive commit does not add the archived change directory'
          : 'the archive commit adds more than one archived directory for the change',
    }
  }
  const reviewedList = await treeBlobs(workspace, reviewed, [active], runGit, input.signal)
  if (reviewedList === undefined) {
    return { ok: false, reason: 'the reviewed change tree cannot be read' }
  }
  const reviewedBlobs = blobMapOf(reviewedList)
  const archivedBlobsAt = await treeBlobs(
    workspace,
    archived,
    ['openspec/changes'],
    runGit,
    input.signal,
  )
  if (archivedBlobsAt === undefined) {
    return { ok: false, reason: 'the archived commit tree cannot be read' }
  }
  const archivedTree = blobMapOf(archivedBlobsAt)
  // The archived copy is the reviewed change, path for path and byte for byte.
  for (const [path, blob] of reviewedBlobs) {
    const relative = path.slice(active.length)
    const copied = archivedTree.get(`${archivedRoot}${relative}`)
    if (copied === undefined) {
      return { ok: false, reason: `the archive commit omits "${path}"` }
    }
    if (copied !== blob) {
      return { ok: false, reason: `the archived copy of "${path}" differs from the reviewed file` }
    }
  }
  for (const path of archivedTree.keys()) {
    if (!under(archivedRoot, path)) continue
    const relative = path.slice(archivedRoot.length)
    if (!reviewedBlobs.has(`${active}${relative}`)) {
      return { ok: false, reason: `the archive commit adds an unrelated file "${path}"` }
    }
  }
  const activeAtArchive = await treeBlobs(workspace, archived, [active], runGit, input.signal)
  if (activeAtArchive === undefined) {
    return { ok: false, reason: 'the archived commit tree cannot be read' }
  }
  if (activeAtArchive.length > 0) {
    return {
      ok: false,
      reason: `the active change directory "${active}" still exists at the archive commit`,
    }
  }
  // Every changed path must be the archive move itself or a synchronized spec.
  const mainSpecsBeforeList = await treeBlobs(
    workspace,
    reviewed,
    ['openspec/specs'],
    runGit,
    input.signal,
  )
  if (mainSpecsBeforeList === undefined) {
    return { ok: false, reason: 'the reviewed main specs cannot be read' }
  }
  const mainSpecsAfterList = await treeBlobs(
    workspace,
    archived,
    ['openspec/specs'],
    runGit,
    input.signal,
  )
  if (mainSpecsAfterList === undefined) {
    return { ok: false, reason: 'the archived main specs cannot be read' }
  }
  const mainSpecsBefore = blobMapOf(mainSpecsBeforeList)
  const mainSpecsAfter = blobMapOf(mainSpecsAfterList)
  const deltaList = await treeBlobs(workspace, reviewed, [`${active}/specs`], runGit, input.signal)
  if (deltaList === undefined) {
    return { ok: false, reason: 'the reviewed delta specs cannot be read' }
  }
  const deltaBlobs = deltaList.filter((entry) =>
    /^specs\/[a-z0-9][a-z0-9-]*\/spec\.md$/u.test(entry.path.slice(active.length + 1)),
  )
  const expectedSpecs = new Set<string>()
  for (const entry of deltaBlobs) {
    const capability = entry.path.slice(`${active}/specs/`.length, -'/spec.md'.length)
    const target = `openspec/specs/${capability}/spec.md`
    const delta = (await readBlob(workspace, entry.blob, runGit, input.signal))?.toString('utf8')
    if (delta === undefined) {
      return { ok: false, reason: `the reviewed delta "${entry.path}" cannot be read` }
    }
    const beforeBlob = mainSpecsBefore.get(target)
    const beforeRead =
      beforeBlob === undefined
        ? undefined
        : await readBlob(workspace, beforeBlob, runGit, input.signal)
    if (beforeBlob !== undefined && beforeRead === undefined) {
      return { ok: false, reason: `the reviewed main spec "${target}" cannot be read` }
    }
    const before = beforeRead?.toString('utf8')
    const afterBlob = mainSpecsAfter.get(target)
    const afterRead =
      afterBlob === undefined
        ? undefined
        : await readBlob(workspace, afterBlob, runGit, input.signal)
    if (afterBlob !== undefined && afterRead === undefined) {
      return { ok: false, reason: `the archived main spec "${target}" cannot be read` }
    }
    const after = afterRead?.toString('utf8')
    if (before !== undefined) {
      const expected = syncedSpec(before, delta)
      if (expected === undefined) {
        return {
          ok: false,
          reason: `the reviewed delta "${entry.path}" does not apply to its main spec`,
        }
      }
      const expectedNormalized = normalizeBlock(expected)
      const actualNormalized = after === undefined ? undefined : normalizeBlock(after)
      if (actualNormalized !== expectedNormalized) {
        return {
          ok: false,
          reason: `the archived main spec "${target}" is not the exact delta sync`,
        }
      }
      if (actualNormalized !== normalizeBlock(before)) expectedSpecs.add(target)
    } else {
      if (after === undefined || !newCapabilityMatches(delta, after)) {
        return {
          ok: false,
          reason: `the archived main spec "${target}" does not copy the reviewed delta`,
        }
      }
      expectedSpecs.add(target)
    }
  }
  for (const change_ of changes) {
    if (change_.status === 'R' || change_.status === 'C') {
      return { ok: false, reason: 'the archive commit renames or copies an unexpected path' }
    }
    if (under(active, change_.path)) continue
    if (under(archivedRoot, change_.path)) continue
    if (under('openspec/specs', change_.path)) {
      if (!expectedSpecs.has(change_.path)) {
        return {
          ok: false,
          reason: `the archive commit changes an unreviewed spec "${change_.path}"`,
        }
      }
      continue
    }
    return { ok: false, reason: `the archive commit changes an unrelated path "${change_.path}"` }
  }
  return { ok: true, archivedPath: archivedRoot }
}

/* ------------------------------------------------------------------ */
/* managed base updates                                                */
/* ------------------------------------------------------------------ */

/** The outcome of one managed base update, with the resulting branch head. */
export type ManagedUpdateResult =
  | { readonly ok: true; readonly head: string; readonly transition: 'no-op' | 'updated' }
  | {
      readonly ok: false
      readonly reason: string
      /** Whether the failed attempt recorded a conflict obligation. */
      readonly conflict?: MergeConflictIdentity
    }

/**
 * Whether a recorded conflict has a completed resolution at `head`: the branch
 * contains both the attempted head and the attempted base and has moved past
 * the attempt. An abort that restores the attempt is not a resolution.
 */
export async function mergeResolutionError(
  input: {
    readonly workspace: string
    readonly state: MergeState
    readonly head: string
  },
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const conflict = input.state.conflictAt
  if (conflict === undefined)
    return 'the merge state is review-required without a conflict identity'
  if (input.head === conflict.branchHead) {
    return 'the branch is still at the attempted head; resolve the recorded conflict before a managed update'
  }
  const containsAttempt = await isAncestor(
    input.workspace,
    conflict.branchHead,
    input.head,
    runGit,
    signal,
  )
  if (containsAttempt !== true) {
    return 'the branch no longer contains the attempted head; restore the reviewed branch'
  }
  const containsBase = await isAncestor(
    input.workspace,
    conflict.baseHead,
    input.head,
    runGit,
    signal,
  )
  if (containsBase !== true) {
    return 'the branch does not contain the attempted base; a completed resolution commit is required'
  }
  return undefined
}

/** Whether `commit` has exactly the pinned parents and the automatic merge tree. */
export async function verifyMergeCommit(
  input: {
    readonly workspace: string
    readonly previousHead: string
    readonly baseHead: string
    readonly commit: string
  },
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const identity = await commitIdentity(input.workspace, input.commit, runGit, signal)
  if (identity === undefined) return 'the resulting commit cannot be read'
  const parents = identity.parents
  if (parents.length !== 2 || parents[0] !== input.previousHead || parents[1] !== input.baseHead) {
    return 'the resulting commit does not have the pinned branch and base parents'
  }
  const expected = await automaticMergeTree(
    input.workspace,
    input.previousHead,
    input.baseHead,
    runGit,
    signal,
  )
  if (expected === undefined)
    return 'the automatic merge result of the pinned pair cannot be computed'
  if (identity.tree !== expected) {
    return 'the resulting commit tree is not the automatic merge result'
  }
  return undefined
}

/** The worktree's pending merge head, or absent when Git proves none is in progress. */
async function mergeHeadState(
  workspace: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<{ readonly readable: true; readonly head?: string } | { readonly readable: false }> {
  try {
    const raw = (
      await runGit(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], workspace, signal)
    )
      .toString('utf8')
      .trim()
    return raw === '' ? { readable: true } : { readable: true, head: raw }
  } catch (error) {
    if (signal?.aborted === true) throw error
    // Exit 1 is the ordinary "no MERGE_HEAD" answer; any other failure is unreadable.
    return error instanceof GitError && error.exitCode === 1
      ? { readable: true }
      : { readable: false }
  }
}

/**
 * Perform one managed base update on the change branch. The attempted pair is
 * persisted before the merge runs; a conflict is recorded as `review-required`
 * before the attempt is aborted, and the original head is verified after the
 * abort. A failed automatic attempt never advances the branch.
 */
export async function runManagedBaseUpdate(input: {
  readonly workspace: string
  readonly change: string
  readonly branch: string
  readonly base: string
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}): Promise<ManagedUpdateResult> {
  const runGit = input.runGit ?? defaultGit
  const { workspace, change } = input
  if (!CHANGE_NAME.test(change)) {
    return { ok: false, reason: `"${change.slice(0, 60)}" is not a valid change name` }
  }
  return await serialized(`${workspace}\u0000${change}`, async () => {
    const branchHead = await resolveCommit(workspace, input.branch, runGit, input.signal)
    const baseHead = await resolveCommit(workspace, input.base, runGit, input.signal)
    if (branchHead === undefined || baseHead === undefined) {
      return { ok: false, reason: 'the branch or base reference cannot be resolved' }
    }
    // The merge runs in the current checkout: pin both the symbolic branch and
    // its commit before reading state or touching the branch.
    const expectedRef = `refs/heads/${input.branch.replace(/^refs\/heads\//u, '')}`
    let symbolic: string | undefined
    try {
      symbolic = (await runGit(['symbolic-ref', '-q', 'HEAD'], workspace, input.signal))
        .toString('utf8')
        .trim()
    } catch (error) {
      if (input.signal?.aborted === true) throw error
      symbolic = undefined
    }
    const checkoutHead = await resolveCommit(workspace, 'HEAD', runGit, input.signal)
    if (symbolic !== expectedRef || checkoutHead !== branchHead) {
      return {
        ok: false,
        reason: `the checkout is not on the change branch "${input.branch}" at its pinned head; the managed base update runs nothing`,
      }
    }
    const read = await readMergeState(workspace, change)
    if (!read.ok) return { ok: false, reason: read.reason }
    if (read.state?.state === 'review-required') {
      const unresolved = await mergeResolutionError(
        { workspace, state: read.state, head: branchHead },
        runGit,
        input.signal,
      )
      if (unresolved !== undefined) return { ok: false, reason: unresolved }
    }
    const unmerged = await unmergedPaths(workspace, runGit, input.signal)
    if (unmerged === undefined) {
      return {
        ok: false,
        reason: 'the Git index state cannot be read; repair the repository before a managed update',
      }
    }
    if (unmerged.length > 0) {
      return {
        ok: false,
        reason: `the Git index has unresolved entries (${unmerged.slice(0, 5).join(', ')}); complete or abort the previous merge before a managed update`,
      }
    }
    const pending = await mergeHeadState(workspace, runGit, input.signal)
    if (!pending.readable) {
      return {
        ok: false,
        reason:
          'the merge state of the worktree cannot be read; repair the repository before a managed update',
      }
    }
    if (pending.head !== undefined) {
      return {
        ok: false,
        reason:
          'a merge is already in progress in the worktree; complete or abort it before a managed update',
      }
    }
    const containsBase = await isAncestor(workspace, baseHead, branchHead, runGit, input.signal)
    if (containsBase === undefined) {
      return { ok: false, reason: 'the base containment in the branch cannot be checked' }
    }
    if (containsBase) {
      // A no-op keeps the existing evidence and any outstanding conflict state.
      return { ok: true, head: branchHead, transition: 'no-op' }
    }
    // Diagnose the pinned pair before touching the branch: a known conflict is
    // recorded without starting a merge in the worktree.
    const automatic = await automaticMergeOutcome(
      workspace,
      branchHead,
      baseHead,
      runGit,
      input.signal,
    )
    const conflict: MergeConflictIdentity = { baseHead, branchHead }
    if (automatic.kind === 'conflict') {
      const recorded = await writeMergeState(workspace, change, {
        version: 1,
        baseRef: input.base,
        baseHead,
        branchHead,
        state: 'review-required',
        conflictAt: conflict,
      })
      if (!recorded.ok) {
        return {
          ok: false,
          reason: `the conflict could not be recorded (${recorded.reason}); the branch is unchanged`,
        }
      }
      return {
        ok: false,
        reason:
          'the automatic merge conflicts with the base; the conflict is recorded and the branch is unchanged',
        conflict,
      }
    }
    if (automatic.kind === 'unavailable') {
      return {
        ok: false,
        reason:
          'the automatic merge result of the pinned pair cannot be computed; the branch is unchanged',
      }
    }
    // Persist the attempted pair before any mutation.
    const attempted: MergeState = {
      version: 1,
      baseRef: input.base,
      baseHead,
      branchHead,
      state: read.state?.state ?? 'ready',
      ...(read.state?.conflictAt === undefined ? {} : { conflictAt: read.state.conflictAt }),
    }
    const persisted = await writeMergeState(workspace, change, attempted)
    if (!persisted.ok) return { ok: false, reason: persisted.reason }
    let failed = false
    try {
      await runGit(['merge', '--no-ff', '--no-edit', baseHead], workspace, input.signal)
    } catch {
      failed = true
    }
    // Diagnostics, obligation persistence, and recovery after the modifying
    // merge must survive a cancelled caller signal.
    const cleanupSignal = new AbortController().signal
    if (failed) {
      const unmergedAfter = await unmergedPaths(workspace, runGit, cleanupSignal)
      const pendingAfter = await mergeHeadState(workspace, runGit, cleanupSignal)
      // Only the attempt that just started from a verified clean state owns its
      // MERGE_HEAD. A foreign or unreadable MERGE_HEAD is never aborted.
      const ownAttempt =
        pendingAfter.readable && pendingAfter.head !== undefined && pendingAfter.head === baseHead
      const confirmedConflict =
        ownAttempt && (unmergedAfter === undefined || unmergedAfter.length > 0)
      const cleanFailure =
        unmergedAfter !== undefined &&
        unmergedAfter.length === 0 &&
        pendingAfter.readable &&
        pendingAfter.head === undefined
      if (!cleanFailure) {
        // A confirmed new conflict replaces the established identity; a failed
        // attempt without one retains the prior identity, or records the
        // blocking recovery obligation when no prior conflict exists.
        const obligation = confirmedConflict ? conflict : (attempted.conflictAt ?? conflict)
        const recorded = await writeMergeState(workspace, change, {
          ...attempted,
          state: 'review-required',
          conflictAt: obligation,
        })
        if (!recorded.ok) {
          return {
            ok: false,
            reason: `the failed merge could not be recorded (${recorded.reason}); recover the worktree before another attempt`,
            conflict: obligation,
          }
        }
        if (!ownAttempt) {
          return {
            ok: false,
            reason:
              pendingAfter.readable && pendingAfter.head !== undefined
                ? 'the failed merge belongs to a foreign in-progress merge; the worktree was left untouched and the recovery obligation is recorded'
                : 'the failed merge state could not be confirmed as this managed attempt; the worktree was left untouched and the recovery obligation is recorded',
            conflict: obligation,
          }
        }
        try {
          await runGit(['merge', '--abort'], workspace, cleanupSignal)
        } catch {
          return {
            ok: false,
            reason:
              'the failed merge could not be aborted; the conflict obligation is recorded and the worktree needs recovery',
            conflict: obligation,
          }
        }
        const restored = await resolveCommit(workspace, 'HEAD', runGit, cleanupSignal)
        if (restored !== branchHead) {
          return {
            ok: false,
            reason:
              'the aborted merge did not restore the original branch head; the conflict obligation is recorded and the branch needs recovery',
            conflict: obligation,
          }
        }
        return {
          ok: false,
          reason: confirmedConflict
            ? 'the automatic merge conflicts with the base; the conflict is recorded and the branch is unchanged'
            : 'the automatic merge failed without a confirmed conflict; the failed attempt was aborted and the prior obligation, if any, is retained',
          conflict: obligation,
        }
      }
      const restored = await resolveCommit(workspace, 'HEAD', runGit, cleanupSignal)
      return {
        ok: false,
        reason:
          restored === branchHead
            ? 'the automatic merge failed without a conflict; the branch is unchanged'
            : 'the failed merge left the branch at an unexpected head; recover it before another attempt',
      }
    }
    const updated = await resolveCommit(workspace, 'HEAD', runGit, cleanupSignal)
    if (updated === undefined || updated === branchHead) {
      return { ok: false, reason: 'the merge did not create a readable merge commit' }
    }
    const invalid = await verifyMergeCommit(
      { workspace, previousHead: branchHead, baseHead, commit: updated },
      runGit,
      cleanupSignal,
    )
    if (invalid !== undefined) {
      const recorded = await writeMergeState(workspace, change, {
        version: 1,
        baseRef: input.base,
        baseHead,
        // The attempt is the previous head; the unexpected commit is the current
        // tree the next review must cover, so a completed resolution can be
        // recognized only when it contains that attempt and the base.
        branchHead,
        state: 'review-required',
        conflictAt: { baseHead, branchHead },
      })
      return {
        ok: false,
        reason: recorded.ok
          ? `${invalid}; the unverified transition is recorded and the branch needs review`
          : `${invalid}; the unverified transition could not be recorded and needs manual recovery`,
      }
    }
    return { ok: true, head: updated, transition: 'updated' }
  })
}

/** The narrow service backlog automation consumes for managed integration. */
export interface WorkflowsMergeGateService {
  authorize(input: MergeAuthorizationInput): Promise<MergeAuthorization>
  baseUpdate(input: {
    readonly workspace: string
    readonly change: string
    readonly branch: string
    readonly base: string
    readonly runGit?: GitRunner
    readonly signal?: AbortSignal
  }): Promise<ManagedUpdateResult>
}

/* ------------------------------------------------------------------ */
/* the managed merge authorization                                     */
/* ------------------------------------------------------------------ */

const INTEGRATION_RECORD = 'integration-review'

export interface MergeAuthorizationInput {
  /** The canonical change worktree. */
  readonly workspace: string
  readonly change: string
  /** The source branch proposed for the merge. */
  readonly branch: string
  /** The target reference proposed for the merge. */
  readonly base: string
  /** Dispatched lane deliveries, when the readiness evaluation still needs them. */
  readonly lanes?: readonly IntegrationLaneDelivery[]
  /** The workspace's live and waiting reviews. */
  readonly live?: readonly ReviewLiveEntry[]
  /** The current settled task reviews. */
  readonly settled?: readonly ReviewSettledEntry[]
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}

export type MergeAuthorization =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string }

export interface IntegrationCoverageResult {
  readonly ok: boolean
  readonly cleanTransition: boolean
  readonly detail?: string
  readonly record?: Record<string, unknown>
}

/** One conversion rule for every merge-state status surface. */
export function mergeStateStatusOf(merge: MergeStateRead | undefined): {
  readonly state: MergeStateStatus
  readonly conflictAt?: MergeConflictIdentity
  readonly detail?: string
  readonly remedy?: string
} {
  if (merge === undefined) {
    return {
      state: 'review-required',
      detail: 'the merge state could not be read',
      remedy: 'repair the workspace merge state and retry',
    }
  }
  if (!merge.ok) {
    return {
      state: 'review-required',
      detail: `the merge state is unreadable: ${bounded(merge.reason)}`,
      remedy: 'repair the workspace merge state and retry',
    }
  }
  if (merge.state?.state === 'review-required') {
    return {
      state: 'review-required',
      ...(merge.state.conflictAt === undefined ? {} : { conflictAt: merge.state.conflictAt }),
    }
  }
  return { state: 'ready' }
}

/**
 * Verify that an integration PASS still covers the current branch through
 * commits that are only exact automatic base merges. The reviewed commit and
 * its plan stay the evidence; a clean base update may legitimately change owned
 * paths, while any self implementation edit or plan edit refuses coverage.
 */
interface CleanTransitionSequence {
  readonly ok: boolean
  readonly detail?: string
  readonly archived?: {
    readonly h1: string
    readonly h2: string
    readonly archivedPath: string
  }
}

/**
 * Verify one ordered sequence of clean transitions from the reviewed head:
 * exact automatic base merges, standard archive commits, and context-preserving
 * unarchive commits. Any other commit or changed plan artifact refuses.
 */
async function verifyCleanTransitionSequence(input: {
  readonly workspace: string
  readonly change: string
  readonly reviewedHead: string
  readonly head: string
  readonly baseHead: string
  readonly runGit: GitRunner
  readonly signal?: AbortSignal
}): Promise<CleanTransitionSequence> {
  const { workspace, change, reviewedHead, head, baseHead, runGit, signal } = input
  const range = await firstParentCommits(workspace, reviewedHead, head, runGit, signal)
  if (range === undefined || range.length === 0 || range.length > 20) {
    return {
      ok: false,
      detail:
        'the commits after the reviewed revision are not a verified clean transition; run a fresh integration review',
    }
  }
  let previous = reviewedHead
  let archived: { h1: string; h2: string; archivedPath: string } | undefined
  for (const commit of range) {
    const identity = await commitIdentity(workspace, commit, runGit, signal)
    if (identity === undefined) {
      return { ok: false, detail: 'a commit after the reviewed revision cannot be read' }
    }
    const [first, second] = identity.parents
    if (identity.parents.length === 2) {
      if (first !== previous || second === undefined) {
        return {
          ok: false,
          detail: 'a commit after the reviewed revision is not a clean merge of the base',
        }
      }
      const expected = await automaticMergeTree(workspace, first, second, runGit, signal)
      if (expected === undefined || expected !== identity.tree) {
        return {
          ok: false,
          detail:
            'a commit after the reviewed revision introduced edits that are not the automatic base merge',
        }
      }
      const fromBase = await isAncestor(workspace, second, baseHead, runGit, signal)
      if (fromBase !== true) {
        return {
          ok: false,
          detail:
            'a commit after the reviewed revision merges a branch that is not contained in the target base',
        }
      }
      previous = commit
      continue
    }
    if (identity.parents.length !== 1 || first !== previous) {
      return {
        ok: false,
        detail: 'the branch carries an unreviewed change after the integration PASS',
      }
    }
    if (archived === undefined) {
      const changedPlan = await changedChangeArtifacts(
        workspace,
        change,
        reviewedHead,
        previous,
        runGit,
        signal,
      )
      if (changedPlan === undefined) {
        return {
          ok: false,
          detail: 'the reviewed change artifacts cannot be compared with the archive transition',
        }
      }
      if (changedPlan.length > 0) {
        return {
          ok: false,
          detail: `the change plan or artifacts changed after the reviewed revision: ${changedPlan.slice(0, 3).join(', ')}`,
        }
      }
      const transition = await verifyArchiveTransition({
        workspace,
        change,
        reviewedHead: previous,
        archivedHead: commit,
        runGit,
        ...(signal === undefined ? {} : { signal }),
      })
      if (!transition.ok) {
        return {
          ok: false,
          detail: `the branch carries an unreviewed change after the integration PASS: ${transition.reason}`,
        }
      }
      archived = { h1: previous, h2: commit, archivedPath: transition.archivedPath }
    } else {
      const restored = await verifyUnarchiveCommit({
        workspace,
        change,
        h1: archived.h1,
        h2: archived.h2,
        archivedPath: archived.archivedPath,
        parent: previous,
        head: commit,
        runGit,
        ...(signal === undefined ? {} : { signal }),
      })
      if (!restored.ok) {
        return {
          ok: false,
          detail: restored.detail ?? 'the restoration commit is not a clean unarchive',
        }
      }
      archived = undefined
    }
    previous = commit
  }
  if (previous !== head) {
    return {
      ok: false,
      detail: 'the reviewed revision transition does not reach the proposed branch head',
    }
  }
  return { ok: true, ...(archived === undefined ? {} : { archived }) }
}

export async function verifyCleanIntegrationCoverage(input: {
  readonly workspace: string
  readonly change: string
  readonly record: Readonly<Record<string, unknown>>
  readonly branchHead?: string
  readonly baseHead?: string
  readonly baseRef?: string
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}): Promise<{ readonly ok: boolean; readonly detail?: string }> {
  const runGit = input.runGit ?? defaultGit
  const { workspace, change, record } = input
  if (!CHANGE_NAME.test(change))
    return { ok: false, detail: `"${bounded(change)}" is not a valid change name` }
  if (record.verdict !== 'PASS') {
    return { ok: false, detail: `the current integration verdict is ${String(record.verdict)}` }
  }
  const ownership = await integrationWorkspaceError(record, workspace)
  if (ownership !== undefined) return { ok: false, detail: ownership }
  const conformance = await integrationConformanceRecordError({ workspace, change, record })
  if (conformance !== undefined) return { ok: false, detail: conformance }
  const binding = integrationBindingError(record, workspace)
  if (binding !== undefined) return { ok: false, detail: binding }
  const reviewedHead =
    typeof record.reviewedHead === 'string' && STATE_ID.test(record.reviewedHead)
      ? record.reviewedHead
      : undefined
  if (reviewedHead === undefined) {
    return {
      ok: false,
      detail: 'the integration record does not name the reviewed branch revision',
    }
  }
  const branchHead =
    input.branchHead ?? (await resolveCommit(workspace, 'HEAD', runGit, input.signal))
  if (branchHead === undefined) {
    return { ok: false, detail: 'the current branch head cannot be resolved' }
  }
  if (branchHead === reviewedHead) {
    return {
      ok: false,
      detail: 'the branch head equals the reviewed revision; the worktree evidence is not current',
    }
  }
  const merge = await readMergeState(workspace, change)
  if (!merge.ok) return { ok: false, detail: bounded(merge.reason) }
  const resolution = resolutionError(record, merge.state)
  if (resolution !== undefined) return { ok: false, detail: resolution }
  let baseHead = input.baseHead
  if (baseHead === undefined) {
    const baseRef =
      input.baseRef ??
      merge.state?.baseRef ??
      (typeof record.baseRef === 'string' && record.baseRef.trim() !== ''
        ? record.baseRef
        : undefined)
    if (baseRef !== undefined) {
      baseHead = await resolveCommit(workspace, baseRef, runGit, input.signal)
    }
  }
  if (baseHead === undefined) {
    return { ok: false, detail: 'the target base of the clean base update cannot be resolved' }
  }
  const sequence = await verifyCleanTransitionSequence({
    workspace,
    change,
    reviewedHead,
    head: branchHead,
    baseHead,
    runGit,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (!sequence.ok) {
    return {
      ok: false,
      detail: `${sequence.detail ?? 'the clean transition cannot be verified'}; run a fresh integration review`,
    }
  }
  if (sequence.archived === undefined) {
    const changedPlan = await changedChangeArtifacts(
      workspace,
      change,
      reviewedHead,
      branchHead,
      runGit,
      input.signal,
    )
    if (changedPlan === undefined) {
      return {
        ok: false,
        detail: 'the reviewed change artifacts cannot be compared with the branch head',
      }
    }
    if (changedPlan.length > 0) {
      return {
        ok: false,
        detail: `the change plan or artifacts changed after the reviewed revision: ${changedPlan.slice(0, 3).join(', ')}`,
      }
    }
  }
  const digestError = await reviewedDigestError({
    workspace,
    change,
    reviewedHead,
    record,
    runGit,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (digestError !== undefined) return { ok: false, detail: digestError }
  if (sequence.archived !== undefined) {
    const conformance = await archivedConformanceError({
      workspace,
      change,
      reviewedHead,
      record,
      runGit,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (conformance !== undefined) return { ok: false, detail: conformance }
    return { ok: true }
  }
  const head = await resolveCommit(workspace, 'HEAD', runGit, input.signal)
  if (head !== branchHead) {
    return {
      ok: false,
      detail:
        'the worktree is not checked out at the proposed branch head; the clean transition cannot be verified',
    }
  }
  const currentDigest = await currentSpecDigest(workspace, change)
  if (!(await cleanTransitionWorktreeCurrent(workspace, change, currentDigest, record, runGit))) {
    return {
      ok: false,
      detail:
        'the worktree no longer matches the verified clean base update; commit or discard local edits and run a fresh integration review',
    }
  }
  return { ok: true }
}

async function gitTextAt(
  workspace: string,
  revision: string,
  path: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string | undefined> {
  try {
    return (await runGit(['show', `${revision}:${path}`], workspace, signal)).toString('utf8')
  } catch {
    return undefined
  }
}

/** Apply only the reverse of the H1 -> H2 archive sync onto the parent state. */
async function inverseArchiveSpecResult(input: {
  readonly workspace: string
  readonly h1: string
  readonly h2: string
  readonly parent: string
  readonly path: string
  readonly runGit: GitRunner
  readonly signal?: AbortSignal
}): Promise<string | undefined> {
  const original = await gitTextAt(
    input.workspace,
    input.h1,
    input.path,
    input.runGit,
    input.signal,
  )
  const archived = await gitTextAt(
    input.workspace,
    input.h2,
    input.path,
    input.runGit,
    input.signal,
  )
  const before = await gitTextAt(
    input.workspace,
    input.parent,
    input.path,
    input.runGit,
    input.signal,
  )
  if (original === undefined || archived === undefined || before === undefined) return undefined
  const directory = await mkdtemp(join(tmpdir(), 'dsh-unarchive-spec-'))
  try {
    const ours = join(directory, 'parent')
    const base = join(directory, 'archived')
    const theirs = join(directory, 'original')
    await writeFile(ours, before, 'utf8')
    await writeFile(base, archived, 'utf8')
    await writeFile(theirs, original, 'utf8')
    try {
      return (
        await input.runGit(['merge-file', '-p', ours, base, theirs], input.workspace, input.signal)
      ).toString('utf8')
    } catch {
      return undefined
    }
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Verify the clean unarchive commit restores exactly the archived change transform. */
async function verifyUnarchiveCommit(input: {
  readonly workspace: string
  readonly change: string
  readonly h1: string
  readonly h2: string
  readonly archivedPath: string
  readonly parent: string
  readonly head: string
  readonly runGit: GitRunner
  readonly signal?: AbortSignal
}): Promise<{ readonly ok: boolean; readonly detail?: string }> {
  const { workspace, change, h1, h2, archivedPath, parent, head, runGit, signal } = input
  const identity = await commitIdentity(workspace, head, runGit, signal)
  if (identity === undefined || identity.parents.length !== 1 || identity.parents[0] !== parent) {
    return { ok: false, detail: 'the restoration is not a single-parent unarchive commit' }
  }
  const active = `openspec/changes/${change}`
  const h1Tree = await treeBlobs(workspace, h1, [active], runGit, signal)
  const headTree = await treeBlobs(workspace, head, [active], runGit, signal)
  const restoredArchived = await treeBlobs(workspace, head, [archivedPath], runGit, signal)
  if (h1Tree === undefined || headTree === undefined || restoredArchived === undefined) {
    return { ok: false, detail: 'the unarchive trees cannot be read' }
  }
  if (restoredArchived.length > 0) {
    return { ok: false, detail: 'the restored head still carries the archived change directory' }
  }
  const before = blobMapOf(h1Tree)
  const after = blobMapOf(headTree)
  if (before.size !== after.size || [...before].some(([path, blob]) => after.get(path) !== blob)) {
    return { ok: false, detail: 'the restored active change differs from the archived source' }
  }
  const h1SpecsList = await treeBlobs(workspace, h1, ['openspec/specs'], runGit, signal)
  const headSpecsList = await treeBlobs(workspace, head, ['openspec/specs'], runGit, signal)
  const deltaList = await treeBlobs(workspace, h1, [`${active}/specs`], runGit, signal)
  if (h1SpecsList === undefined || headSpecsList === undefined || deltaList === undefined) {
    return { ok: false, detail: 'the restoration specs cannot be read' }
  }
  const h1Specs = blobMapOf(h1SpecsList)
  const headSpecs = blobMapOf(headSpecsList)
  const allowedSpecs = new Set<string>()
  for (const entry of deltaList) {
    const capability = /^openspec\/changes\/[^/]+\/specs\/([^/]+)\/spec\.md$/u.exec(entry.path)?.[1]
    if (capability === undefined) continue
    const specPath = `openspec/specs/${capability}/spec.md`
    allowedSpecs.add(specPath)
    const original = h1Specs.get(specPath)
    if (original === undefined) {
      if (headSpecs.has(specPath)) {
        return {
          ok: false,
          detail: `the restored main spec ${specPath} should not exist before the archive created it`,
        }
      }
      continue
    }
    if (!headSpecs.has(specPath)) {
      return { ok: false, detail: `the restored main spec ${specPath} is missing` }
    }
    const expected = await inverseArchiveSpecResult({
      workspace,
      h1,
      h2,
      parent,
      path: specPath,
      runGit,
      ...(signal === undefined ? {} : { signal }),
    })
    const actual = await gitTextAt(workspace, head, specPath, runGit, signal)
    if (expected === undefined || actual === undefined || expected !== actual) {
      return {
        ok: false,
        detail: `the restored main spec ${specPath} does not preserve the parent context while reversing the archive synchronization`,
      }
    }
  }
  const changes = await commitChanges(workspace, parent, head, runGit, signal)
  if (changes === undefined) return { ok: false, detail: 'the restoration diff cannot be read' }
  for (const entry of changes) {
    if (
      !under(active, entry.path) &&
      !under(archivedPath, entry.path) &&
      !allowedSpecs.has(entry.path)
    ) {
      return {
        ok: false,
        detail: `the restoration changes an unexpected path "${entry.path}"`,
      }
    }
  }
  return { ok: true }
}

/**
 * Read the standard integration record and decide whether its PASS covers the
 * current branch either at the live worktree or across a verified clean base
 * update. This is the shared coverage check for archive, status, and start
 * suppression, matching managed merge authorization.
 */
export async function verifyIntegrationCoverage(input: {
  readonly workspace: string
  readonly change: string
  readonly branchHead?: string
  readonly baseHead?: string
  readonly baseRef?: string
  /** Allow a matching scoped PASS across commits outside the owned surface. */
  readonly allowScopedHeadAdvance?: boolean
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}): Promise<IntegrationCoverageResult> {
  const runGit = input.runGit ?? defaultGit
  const { workspace, change } = input
  if (!CHANGE_NAME.test(change)) {
    return {
      ok: false,
      cleanTransition: false,
      detail: `"${bounded(change)}" is not a valid change name`,
    }
  }
  const recordRead = await integrationRecord(workspace, change)
  if (recordRead.record === undefined) {
    return {
      ok: false,
      cleanTransition: false,
      detail: recordRead.error ?? 'the integration record is unavailable',
    }
  }
  const record = recordRead.record
  if (record.verdict !== 'PASS') {
    return {
      ok: false,
      cleanTransition: false,
      detail: `the current integration verdict is ${String(record.verdict)}, not PASS`,
      record,
    }
  }
  const binding = integrationBindingError(record, workspace)
  if (binding !== undefined) return { ok: false, cleanTransition: false, detail: binding, record }
  const branchHead =
    input.branchHead ?? (await resolveCommit(workspace, 'HEAD', runGit, input.signal))
  if (branchHead === undefined) {
    return {
      ok: false,
      cleanTransition: false,
      detail: 'the current branch head cannot be resolved',
      record,
    }
  }
  const reviewedHead =
    typeof record.reviewedHead === 'string' && STATE_ID.test(record.reviewedHead)
      ? record.reviewedHead
      : undefined
  if (reviewedHead !== undefined && reviewedHead !== branchHead) {
    const clean = await verifyCleanIntegrationCoverage({
      workspace,
      change,
      record,
      branchHead,
      ...(input.baseHead === undefined ? {} : { baseHead: input.baseHead }),
      ...(input.baseRef === undefined ? {} : { baseRef: input.baseRef }),
      runGit,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (clean.ok) return { ok: true, cleanTransition: true, record }
    if (input.allowScopedHeadAdvance === true) {
      const scoped = await verifyScopedIntegrationCurrent({
        workspace,
        change,
        record,
        branchHead,
        runGit,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })
      if (scoped.ok) return { ok: true, cleanTransition: false, record }
      return {
        ok: false,
        cleanTransition: false,
        detail: scoped.detail ?? clean.detail,
        record,
      }
    }
    return {
      ok: clean.ok,
      cleanTransition: clean.ok,
      ...(clean.detail === undefined ? {} : { detail: clean.detail }),
      record,
    }
  }
  const contract = {
    kind: 'record' as const,
    rule: INTEGRATION_RECORD,
    change: '{name}',
    phase: 'integration',
    scope: 'whole',
    verdict: 'PASS' as const,
    digest: 'current-worktree' as const,
    path: `.dsh/workflows/records/${INTEGRATION_RECORD}/{name}/integration.json`,
  }
  const current = await verifyEvidence(contract, {
    workspace,
    values: { name: change },
    runGit,
  })
  if (!current.ok) {
    return { ok: false, cleanTransition: false, detail: current.failure.detail, record }
  }
  const merge = await readMergeState(workspace, change)
  if (!merge.ok) return { ok: false, cleanTransition: false, detail: bounded(merge.reason), record }
  const resolution = resolutionError(record, merge.state)
  if (resolution !== undefined) {
    return { ok: false, cleanTransition: false, detail: resolution, record }
  }
  return { ok: true, cleanTransition: false, record }
}

/**
 * Whether a scoped integration PASS still covers the current reviewed inputs
 * after HEAD moved only outside the change's owned surface. Status and start
 * suppression use this narrower currency rule; final merge authorization keeps
 * the strict clean-transition check.
 */
export async function verifyScopedIntegrationCurrent(input: {
  readonly workspace: string
  readonly change: string
  readonly record: Readonly<Record<string, unknown>>
  readonly branchHead?: string
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}): Promise<{ readonly ok: boolean; readonly detail?: string }> {
  const runGit = input.runGit ?? defaultGit
  const { workspace, change, record } = input
  if (!CHANGE_NAME.test(change)) {
    return { ok: false, detail: `"${bounded(change)}" is not a valid change name` }
  }
  if (record.verdict !== 'PASS') {
    return { ok: false, detail: `the current integration verdict is ${String(record.verdict)}` }
  }
  const ownership = await integrationWorkspaceError(record, workspace)
  if (ownership !== undefined) return { ok: false, detail: ownership }
  if (typeof record.scopeDigest !== 'string' || !STATE_ID.test(record.scopeDigest)) {
    return { ok: false, detail: 'the integration PASS carries no scoped worktree digest' }
  }
  const reviewedHead =
    typeof record.reviewedHead === 'string' && STATE_ID.test(record.reviewedHead)
      ? record.reviewedHead
      : undefined
  if (reviewedHead === undefined) {
    return {
      ok: false,
      detail: 'the integration record does not name the reviewed branch revision',
    }
  }
  const branchHead =
    input.branchHead ?? (await resolveCommit(workspace, 'HEAD', runGit, input.signal))
  if (branchHead === undefined) {
    return { ok: false, detail: 'the current branch head cannot be resolved' }
  }
  const current = await currentSpecDigest(workspace, change)
  const scoped = await scopedCurrentWorktreeDigest(workspace, change, current, runGit)
  if (scoped === undefined || scoped !== record.scopeDigest) {
    return {
      ok: false,
      detail: 'the whole-worktree record is stale for the change’s reviewed paths or artifacts',
    }
  }
  const revision = await reviewedRevisionError({
    workspace,
    change,
    reviewedHead,
    record,
    runGit,
  })
  if (revision !== undefined) return { ok: false, detail: revision }
  const merge = await readMergeState(workspace, change)
  if (!merge.ok) return { ok: false, detail: bounded(merge.reason) }
  const resolution = resolutionError(record, merge.state)
  if (resolution !== undefined) return { ok: false, detail: resolution }
  if (merge.state?.state === 'review-required') {
    const unresolved = await mergeResolutionError(
      { workspace, state: merge.state, head: branchHead },
      runGit,
      input.signal,
    )
    if (unresolved !== undefined) return { ok: false, detail: unresolved }
  }
  return { ok: true }
}

function denial(reason: string): MergeAuthorization {
  return { ok: false, reason: `the managed merge is refused: ${reason}` }
}

function bounded(text: string): string {
  const single = text.replace(/\s+/gu, ' ').trim()
  return single.length <= 320 ? single : `${single.slice(0, 319)}…`
}

/** The integration review PASS record, or the reason it cannot authorize a merge. */
async function integrationRecord(
  workspace: string,
  change: string,
): Promise<{ readonly record?: Record<string, unknown>; readonly error?: string }> {
  const path = `.dsh/workflows/records/${INTEGRATION_RECORD}/${change}/integration.json`
  const read = await readWorkspaceFile(workspace, path, MAX_REVIEW_RECORD_BYTES)
  if (read === undefined) {
    return { error: `the current integration-review PASS is missing (${path})` }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(read.text)
  } catch {
    return { error: `the integration record "${path}" is not valid JSON` }
  }
  if (!isRecord(parsed)) return { error: `the integration record "${path}" is not a JSON object` }
  const invalid = localRecordError(parsed)
  if (invalid !== undefined) return { error: `the integration record is invalid: ${invalid}` }
  if (parsed.rule !== INTEGRATION_RECORD) {
    return {
      error: `the integration record belongs to rule "${bounded(String(parsed.rule))}"`,
    }
  }
  if (parsed.change !== change) {
    return {
      error: `the integration record belongs to change "${bounded(String(parsed.change))}"`,
    }
  }
  if (parsed.phase !== 'integration' || parsed.scope !== 'whole') {
    return { error: 'the integration record is not a whole-scope integration verdict' }
  }
  const ownership = await integrationWorkspaceError(parsed, workspace)
  if (ownership !== undefined) return { error: ownership }
  return { record: parsed }
}

/** The reviewer binding the integration record must satisfy. */
function integrationBindingError(
  record: Record<string, unknown>,
  workspace: string,
): string | undefined {
  const binding = reviewerBinding(workspace)
  if (binding?.invalid !== undefined) return binding.invalid
  const target = (record.target ?? {}) as { provider?: unknown; model?: unknown }
  if (!bindingAcceptsProvider(binding, target.provider)) {
    return `the integration record target provider "${String(target.provider)}" is not bound`
  }
  if (binding?.model !== undefined && target.model !== binding.model) {
    return `the integration record target model "${String(target.model)}" is not the bound "${binding.model}"`
  }
  return undefined
}

/** Validate the record's conflict binding for an outstanding obligation. */
function resolutionError(
  record: Record<string, unknown>,
  state: MergeState | undefined,
): string | undefined {
  if (state?.state !== 'review-required') return undefined
  const conflict = state.conflictAt
  if (conflict === undefined)
    return 'the merge state is review-required without a conflict identity'
  const raw = record.resolutionRevision
  if (!isRecord(raw)) {
    return 'no current integration PASS covers the recorded conflict resolution'
  }
  const identity = conflictIdentityOf(raw.conflictAt)
  if (
    identity === undefined ||
    identity.baseHead !== conflict.baseHead ||
    identity.branchHead !== conflict.branchHead
  ) {
    return 'the current integration PASS covers a different conflict resolution'
  }
  if (typeof raw.head !== 'string' || !STATE_ID.test(raw.head)) {
    return 'the current integration PASS names no readable resolved revision'
  }
  if (record.reviewedHead !== raw.head) {
    return 'the current integration PASS does not bind its reviewed revision to the resolution'
  }
  return undefined
}

/**
 * The fail-closed decision an agent or automation obtains immediately before a
 * managed change merge. It re-reads the branch and base, the authoritative
 * integration evidence, the task and lane prerequisites, the conflict
 * obligation, and the automatic mergeability of the pair. The successful
 * response is valid only for the immediately following operation on that pair.
 */
export async function authorizeMerge(input: MergeAuthorizationInput): Promise<MergeAuthorization> {
  const runGit = input.runGit ?? defaultGit
  const { workspace, change } = input
  if (!CHANGE_NAME.test(change)) return denial(`"${bounded(change)}" is not a valid change name`)
  const pending = pendingRollbackBlocks(workspace, change)
  if (!pending.ok) return denial(pending.reason)
  if (input.branch.trim() === '' || input.base.trim() === '') {
    return denial('the source branch and target base must both be named')
  }
  const branchHead = await resolveCommit(workspace, input.branch, runGit, input.signal)
  const baseHead = await resolveCommit(workspace, input.base, runGit, input.signal)
  if (branchHead === undefined) {
    return denial(`the source branch "${bounded(input.branch)}" cannot be resolved`)
  }
  if (baseHead === undefined) {
    return denial(`the target base "${bounded(input.base)}" cannot be resolved`)
  }
  const directory = await resolveChangeDirectory(workspace, change)
  if (directory.candidates !== undefined) {
    return denial(
      `change "${change}" has more than one archived directory: ${directory.candidates.join(', ')}`,
    )
  }
  if (directory.active === undefined && directory.archived === undefined) {
    return denial(`change "${change}" is neither active nor archived in this worktree`)
  }
  const recordRead = await integrationRecord(workspace, change)
  if (recordRead.record === undefined) {
    return denial(
      `${recordRead.error}; run workflows(action: "start", definitionId: "integration-review", change: "${change}") and wait for its PASS`,
    )
  }
  const record = recordRead.record
  if (record.verdict !== 'PASS') {
    const recordPath = `.dsh/workflows/records/${INTEGRATION_RECORD}/${change}/integration.json`
    const findings = Array.isArray(record.findings)
      ? (record.findings as Array<{ readonly class?: unknown }>)
      : []
    const digest = typeof record.digest === 'string' ? record.digest : 'unknown'
    if (record.verdict === 'FINDINGS') {
      return denial(
        `the current integration review is settled on FINDINGS (${String(findings.length)} P0/P1) at digest ${digest} (record ${recordPath})${concentratedClassSuffix(findings)}; ${FINDINGS_REPAIR_GUIDANCE}; re-review only after the reviewed inputs or conflict coverage change; an unchanged ordinary round is suppressed and the owner exception is a separate host-mediated action`,
      )
    }
    if (record.verdict === 'ERROR') {
      const failureClass =
        typeof record.failureClass === 'string' ? ` (${record.failureClass})` : ''
      const detail = typeof record.error === 'string' ? `: ${record.error.slice(0, 160)}` : ''
      const next = isCyberPolicyRecord(record)
        ? 'the provider refused this review under its cybersecurity policy; no approval was produced and repeating the unchanged request is suspended; after resolving the external issue use operator-confirmed recovery (/workflows retry-policy <runId>) for the refused run; the owner exception does not apply'
        : isTerminalReviewRecord(record)
          ? 'an unchanged ordinary round is suppressed until the reviewed inputs or conflict coverage change; the separate host-mediated owner exception may authorize one exceptional round without granting approval'
          : `fix the start or transport failure and retry; run workflows(action: "start", definitionId: "integration-review", change: "${change}") and wait for its PASS`
      return denial(
        `the current integration review is settled on ERROR${failureClass} at digest ${digest} (record ${recordPath})${detail}${concentratedClassSuffix(findings)}; ${next}`,
      )
    }
    return denial(
      `the current integration verdict is ${String(record.verdict)}; only a current PASS authorizes a managed merge; run workflows(action: "start", definitionId: "integration-review", change: "${change}") and wait for its PASS`,
    )
  }
  const binding = integrationBindingError(record, workspace)
  if (binding !== undefined) return denial(bounded(binding))
  const reviewedHead = typeof record.reviewedHead === 'string' ? record.reviewedHead : undefined
  if (reviewedHead === undefined || !STATE_ID.test(reviewedHead)) {
    return denial(
      'the integration record does not name the reviewed branch revision; run a fresh integration review',
    )
  }
  const merge = await readMergeState(workspace, change)
  if (!merge.ok) return denial(bounded(merge.reason))
  if (
    merge.state === undefined &&
    (record.baseRef !== undefined ||
      record.baseHead !== undefined ||
      record.resolutionRevision !== undefined)
  ) {
    return denial(
      'the workspace merge state is missing for an established integration attempt; restore the merge state evidence before authorizing another merge',
    )
  }
  let state = merge.state
  if (state?.state === 'review-required') {
    const reconciled = await reconcileConflictObligation({
      workspace,
      change,
      runGit,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (reconciled.cleared) {
      const latest = await readMergeState(workspace, change)
      if (!latest.ok) return denial(bounded(latest.reason))
      state = latest.state
    }
  }
  const unmerged = await unmergedPaths(workspace, runGit, input.signal)
  if (unmerged === undefined) {
    return denial('the Git index state cannot be read')
  }
  if (unmerged.length > 0) {
    return denial(
      `the Git index has unresolved entries: ${unmerged.slice(0, 5).join(', ')}; complete or abort the merge`,
    )
  }
  const pendingMerge = await mergeHeadState(workspace, runGit, input.signal)
  if (!pendingMerge.readable) {
    return denial(
      'the worktree merge state cannot be read; repair the repository before another managed merge',
    )
  }
  if (pendingMerge.head !== undefined) {
    return denial(
      'a merge is already in progress in the worktree; complete or abort it before a managed merge',
    )
  }
  if (directory.archived !== undefined) {
    const covered = await archivedCoverage(
      { workspace, change, reviewedHead, head: branchHead, baseHead },
      runGit,
      input.signal,
    )
    if (covered !== undefined) return denial(covered)
    const conformance = await archivedConformanceError({
      workspace,
      change,
      reviewedHead,
      record,
      runGit,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (conformance !== undefined) return denial(conformance)
    const resolution = resolutionError(record, state)
    if (resolution !== undefined) return denial(resolution)
    const digestError = await reviewedDigestError({
      workspace,
      change,
      reviewedHead,
      record,
      runGit,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (digestError !== undefined) {
      return denial(
        `${bounded(digestError)}; run workflows(action: "start", definitionId: "integration-review", change: "${change}")`,
      )
    }
    const prereq = await archivedChangeReadiness({
      workspace,
      change,
      reviewedHead,
      runGit,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (!prereq.ready) return denial(`${prereq.detail}; ${prereq.remedy}`)
  } else {
    const readiness = await evaluateIntegrationReadiness({
      workspace,
      change,
      branch: branchHead,
      ...(input.lanes === undefined ? {} : { lanes: input.lanes }),
      ...(input.live === undefined ? {} : { live: input.live }),
      ...(input.settled === undefined ? {} : { settled: input.settled }),
      runGit,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (!readiness.ready) {
      return denial(`${readiness.detail}; ${readiness.remedy}`)
    }
    if (state?.state === 'review-required') {
      const resolution = await mergeResolutionError(
        { workspace, state, head: branchHead },
        runGit,
        input.signal,
      )
      if (resolution !== undefined) return denial(resolution)
    }
    const resolution = resolutionError(record, state)
    if (resolution !== undefined) return denial(resolution)
    const coverage = await verifyIntegrationCoverage({
      workspace,
      change,
      branchHead,
      baseHead,
      runGit,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (!coverage.ok) {
      return denial(
        `${bounded(coverage.detail ?? 'the reviewed evidence is stale')}; run workflows(action: "start", definitionId: "integration-review", change: "${change}")`,
      )
    }
  }
  const automatic = await automaticMergeOutcome(
    workspace,
    branchHead,
    baseHead,
    runGit,
    input.signal,
  )
  if (automatic.kind === 'conflict') {
    const recorded = await updateMergeState(workspace, change, () => ({
      version: 1,
      baseRef: input.base,
      baseHead,
      branchHead,
      state: 'review-required',
      conflictAt: { baseHead, branchHead },
    }))
    if (!recorded.ok) {
      return denial(
        `the automatic merge conflicts with the base and the conflict obligation could not be recorded: ${bounded(recorded.reason)}`,
      )
    }
    return denial(
      'the automatic merge conflicts with the base; the conflict is recorded as review-required and the branch is unchanged',
    )
  }
  if (automatic.kind === 'unavailable') {
    return denial(
      'the branch and base cannot be merged automatically; resolve the conflict on the change branch and run a fresh integration review',
    )
  }
  // The final re-read: a moved branch or base discards this decision.
  const finalBranch = await resolveCommit(workspace, input.branch, runGit, input.signal)
  const finalBase = await resolveCommit(workspace, input.base, runGit, input.signal)
  if (finalBranch !== branchHead || finalBase !== baseHead) {
    return denial('the branch or base moved during authorization; recheck the live pair and retry')
  }
  return { ok: true }
}

/**
 * Verify an archived candidate without recreating its active directory: the
 * recorded reviewed revision is the source of an exact standard archive, and
 * every later commit on the first-parent line is a verified clean merge.
 */
async function archivedCoverage(
  input: {
    readonly workspace: string
    readonly change: string
    readonly reviewedHead: string
    readonly head: string
    readonly baseHead: string
  },
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const sequence = await verifyCleanTransitionSequence({
    workspace: input.workspace,
    change: input.change,
    reviewedHead: input.reviewedHead,
    head: input.head,
    baseHead: input.baseHead,
    runGit,
    ...(signal === undefined ? {} : { signal }),
  })
  if (!sequence.ok) return sequence.detail
  if (sequence.archived === undefined) {
    return 'the archived candidate is not a verified standard archive of the reviewed revision'
  }
  return undefined
}

/**
 * Verify an archived candidate's conformance ledger against the frozen delta
 * specs of its reviewed revision; the verified archive transition copied those
 * files unchanged into the archived directory.
 */
async function archivedConformanceError(input: {
  readonly workspace: string
  readonly change: string
  readonly reviewedHead: string
  readonly record: Readonly<Record<string, unknown>>
  readonly runGit: GitRunner
  readonly signal?: AbortSignal
}): Promise<string | undefined> {
  const active = `openspec/changes/${input.change}`
  const blobs = await treeBlobs(
    input.workspace,
    input.reviewedHead,
    [active],
    input.runGit,
    input.signal,
  )
  if (blobs === undefined) {
    return 'the reviewed change artifacts cannot be read for the conformance ledger; run a fresh integration review'
  }
  const byPath = new Map(blobs.map((entry) => [entry.path, entry.blob]))
  const marker = byPath.get(`${active}/.openspec.yaml`)
  let skipSpecs = false
  if (marker !== undefined) {
    const raw = await readBlob(input.workspace, marker, input.runGit, input.signal)
    if (raw === undefined) {
      return 'the reviewed change metadata cannot be read for the conformance ledger; run a fresh integration review'
    }
    skipSpecs = declaresSkipSpecsText(raw.toString('utf8'))
  }
  const specs: Array<{ readonly capability: string; readonly markdown: string }> = []
  if (!skipSpecs) {
    const prefix = `${active}/specs/`
    for (const entry of blobs) {
      if (!entry.path.startsWith(prefix) || !entry.path.endsWith('/spec.md')) continue
      const relative = entry.path.slice(prefix.length)
      const capability = relative.slice(0, -'/spec.md'.length)
      if (capability === '') {
        return `the delta spec "${relative}" has no capability path; fix the spec headings and run a fresh integration review`
      }
      const raw = await readBlob(input.workspace, entry.blob, input.runGit, input.signal)
      if (raw === undefined) {
        return `the reviewed delta "${entry.path}" cannot be read; run a fresh integration review`
      }
      specs.push({ capability, markdown: raw.toString('utf8') })
    }
  }
  const derived = deriveExpectedConformance(specs)
  if (!derived.ok) {
    return `the delta specs' conformance IDs cannot be derived: ${derived.error}; fix the spec headings and run a fresh integration review`
  }
  return integrationConformanceLedgerDetail(input.record, derived.expected)
}
