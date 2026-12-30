import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { readFileSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { REVIEWER_TOOLS, type ReviewerId, reviewerCandidates } from './reviewers.js'

export type CanonicalReviewState = 'incomplete' | 'pending' | 'findings' | 'stale' | 'pass'
export type SessionReviewOverlay = 'reviewing' | 'unavailable' | 'draft' | 'cancelled'
export type EffectiveReviewState = CanonicalReviewState | SessionReviewOverlay
export type OverlayAction =
  'start-review' | 'review-unavailable' | 'discuss-draft' | 'cancel-review' | 'retry-review'

export interface ParsedReviewRecord {
  readonly ok: true
  readonly reviewer: string
  readonly session: string | null
  readonly reviewedCommit: string
  readonly verdict: 'PASS' | 'FINDINGS'
  readonly findings: string | null
}

export interface InvalidReviewRecord {
  readonly ok: false
  readonly reason: string
}

export type ReviewRecordParse = ParsedReviewRecord | InvalidReviewRecord

export interface CanonicalAdmissionEvidence {
  readonly complete: boolean
  readonly currentDigest: string
  readonly record: ReviewRecordParse | null
  readonly recordCommitted: boolean
  readonly reviewedDigest: string | null
  readonly reviewedCommitResolved: boolean
}

export interface CanonicalAdmission {
  readonly state: CanonicalReviewState
  readonly reason: string
  readonly reviewer?: string
  readonly reviewedCommit?: string
  readonly findings?: string | null
}

export interface PlanInputCollection {
  readonly complete: boolean
  readonly skipSpecs: boolean
  readonly missing: readonly string[]
  readonly files: ReadonlyMap<string, Uint8Array>
}

export interface CollectPlanInputOptions {
  readonly trackedApproved?: readonly string[]
}

export interface CallableReviewer {
  readonly reviewer: ReviewerId
  readonly tool: string
  readonly fallback: boolean
}

function normalizePath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\.\//u, '')
}

/** Only these paths belong to the plan digest; delivery evidence never does. */
export function isPlanInputPath(path: string): boolean {
  const normalized = normalizePath(path)
  return (
    normalized === 'proposal.md' ||
    normalized === 'design.md' ||
    normalized === 'tasks.md' ||
    (normalized.startsWith('specs/') && normalized.endsWith('.md')) ||
    (normalized.startsWith('design/approved/') && normalized.length > 'design/approved/'.length)
  )
}

/** Normalize only task checkbox bytes; every other byte, including invalid UTF-8, stays intact. */
function normalizeTaskBytes(input: Uint8Array): Uint8Array {
  const bytes = Buffer.from(input)
  let start = 0
  while (start < bytes.length) {
    let end = start
    while (end < bytes.length && bytes[end] !== 0x0a && bytes[end] !== 0x0d) end++
    let index = start
    while (index < end && (bytes[index] === 0x20 || bytes[index] === 0x09)) index++
    if (index < end && (bytes[index] === 0x2d || bytes[index] === 0x2a)) {
      index++
      let hasSpace = false
      while (index < end && (bytes[index] === 0x20 || bytes[index] === 0x09)) {
        hasSpace = true
        index++
      }
      if (
        hasSpace &&
        index + 3 < end &&
        bytes[index] === 0x5b &&
        (bytes[index + 1] === 0x20 || bytes[index + 1] === 0x78 || bytes[index + 1] === 0x58) &&
        bytes[index + 2] === 0x5d &&
        (bytes[index + 3] === 0x20 || bytes[index + 3] === 0x09)
      ) {
        bytes[index + 1] = 0x20
      }
    }
    if (end < bytes.length && bytes[end] === 0x0d) end++
    if (end < bytes.length && bytes[end] === 0x0a) end++
    start = end
  }
  return bytes
}

export function hashPlanInputs(files: ReadonlyMap<string, Uint8Array | string>): string {
  const hash = createHash('sha256')
  const entries = [...files.entries()]
    .map(([path, value]) => [normalizePath(path), value] as const)
    .filter(([path]) => isPlanInputPath(path))
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  for (const [path, value] of entries) {
    const raw = typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value)
    const bytes = path === 'tasks.md' ? normalizeTaskBytes(raw) : raw
    hash.update(path)
    hash.update('\0')
    hash.update(String(bytes.length))
    hash.update('\0')
    hash.update(bytes)
    hash.update('\0')
  }
  return hash.digest('hex')
}

async function listFiles(
  root: string,
  prefix: string,
  filter: (path: string) => boolean,
): Promise<string[]> {
  const out: string[] = []
  async function walk(directory: string): Promise<void> {
    let entries: Dirent[]
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) await walk(absolute)
      else if (entry.isFile()) {
        const relativePath = normalizePath(relative(root, absolute))
        if (filter(relativePath)) out.push(relativePath)
      }
    }
  }
  await walk(join(root, prefix))
  return out
}

async function readOptional(file: string): Promise<Uint8Array | undefined> {
  try {
    return await readFile(file)
  } catch {
    return undefined
  }
}

function repositoryRootOf(start: string): string | undefined {
  let current = resolve(start)
  while (basename(current) !== 'openspec') {
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
  return dirname(current)
}

function gitTrackedApproved(changeDir: string): Promise<string[] | null> {
  const root = repositoryRootOf(changeDir)
  if (root === undefined) return Promise.resolve(null)
  const prefix = `${relative(root, resolve(changeDir)).replaceAll('\\', '/')}/`
  return new Promise((resolveResult) => {
    execFile(
      'git',
      ['ls-files', '-z', '--', `${prefix}design/approved`],
      { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => {
        if (error) resolveResult(null)
        else
          resolveResult(
            String(stdout)
              .split('\0')
              .filter((entry) => entry !== '')
              .map((entry) => (entry.startsWith(prefix) ? entry.slice(prefix.length) : entry)),
          )
      },
    )
  })
}

/** Read the allowlisted plan inputs from a working tree. */
export async function collectPlanInputs(
  changeDir: string,
  options: CollectPlanInputOptions = {},
): Promise<PlanInputCollection> {
  let skipSpecs = false
  try {
    const metadata = parseYaml(await readFile(join(changeDir, '.openspec.yaml'), 'utf8')) as unknown
    if (typeof metadata === 'object' && metadata !== null && !Array.isArray(metadata)) {
      skipSpecs = (metadata as Record<string, unknown>).skip_specs === true
    }
  } catch {
    // No metadata or unreadable metadata keeps the normal full-plan requirement.
  }
  const files = new Map<string, Uint8Array>()
  const missing: string[] = []
  for (const required of ['proposal.md', 'design.md', 'tasks.md']) {
    const value = await readOptional(join(changeDir, required))
    if (value === undefined) missing.push(required)
    else files.set(required, value)
  }
  const specs = await listFiles(changeDir, 'specs', (path) => path.endsWith('.md'))
  if (specs.length === 0 && !skipSpecs) missing.push('specs/**/*.md')
  for (const path of specs) {
    const value = await readOptional(join(changeDir, path))
    if (value !== undefined) files.set(path, value)
  }
  let trackedApproved: Set<string>
  if (options.trackedApproved !== undefined) {
    trackedApproved = new Set(options.trackedApproved)
  } else {
    const tracked = await gitTrackedApproved(changeDir)
    if (tracked === null) {
      missing.push('design/approved tracked-file list unavailable')
      trackedApproved = new Set()
    } else {
      trackedApproved = new Set(tracked)
    }
  }
  const approved = (await listFiles(changeDir, 'design/approved', () => true)).filter((path) =>
    trackedApproved.has(path),
  )
  for (const path of approved) {
    const value = await readOptional(join(changeDir, path))
    if (value !== undefined) files.set(path, value)
  }
  const sorted = new Map(
    [...files.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  )
  return { complete: missing.length === 0, skipSpecs, missing, files: sorted }
}

/** Parse the portable Markdown review record; unknown verdicts never pass. */
export function parseSpecReviewRecord(text: string): ReviewRecordParse {
  const fields = new Map<string, string>()
  for (const line of text.split(/\r?\n/u)) {
    const match = /^\s*[-*]\s*\*\*([^*]+)\*\*:\s*(.+?)\s*$/u.exec(line)
    if (match?.[1] !== undefined && match[2] !== undefined) {
      fields.set(match[1].trim().toLowerCase(), match[2].trim())
    }
  }
  if (fields.size === 0) return { ok: false, reason: 'review record has no named fields' }
  if (fields.has('verdict') === false) return { ok: false, reason: 'review record has no verdict' }
  const verdictText = fields.get('verdict') ?? ''
  const verdict = verdictText.split(/\s+/u)[0]?.toUpperCase()
  if (verdict !== 'PASS' && verdict !== 'FINDINGS') {
    return { ok: false, reason: `unsupported review verdict "${verdictText}"` }
  }
  const reviewer = fields.get('reviewer') ?? fields.get('reviewers')
  if (reviewer === undefined || reviewer.trim() === '') {
    return { ok: false, reason: 'review record has no reviewer' }
  }
  const reviewedCommit = fields.get('reviewed commit') ?? fields.get('reviewed commits')
  if (reviewedCommit === undefined || !/^[0-9a-f]{7,40}$/iu.test(reviewedCommit)) {
    return { ok: false, reason: 'review record has no valid reviewed commit' }
  }
  const session = fields.get('session')
  if (session === undefined || session.trim() === '') {
    return { ok: false, reason: 'review record has no reviewer session' }
  }
  return {
    ok: true,
    reviewer,
    session,
    reviewedCommit: reviewedCommit.toLowerCase(),
    verdict,
    findings: fields.get('findings') ?? fields.get('blocking findings') ?? null,
  }
}

/** Derive canonical revision admission without using any session's availability. */
export function evaluateCanonicalAdmission(
  evidence: CanonicalAdmissionEvidence,
): CanonicalAdmission {
  if (!evidence.complete) return { state: 'incomplete', reason: 'plan artifacts are incomplete' }
  if (evidence.record === null) return { state: 'pending', reason: 'no review record exists' }
  if (!evidence.record.ok) return { state: 'pending', reason: evidence.record.reason }
  const record = evidence.record
  if (!evidence.recordCommitted)
    return { state: 'pending', reason: 'the review record is not committed' }
  if (record.verdict === 'FINDINGS') {
    return {
      state: 'findings',
      reason: 'blocking review findings remain',
      reviewer: record.reviewer,
      reviewedCommit: record.reviewedCommit,
      findings: record.findings,
    }
  }
  if (!evidence.reviewedCommitResolved || evidence.reviewedDigest === null) {
    return { state: 'pending', reason: 'the reviewed commit cannot be resolved or read' }
  }
  if (evidence.reviewedDigest !== evidence.currentDigest) {
    return {
      state: 'stale',
      reason: 'plan inputs changed after the reviewed commit',
      reviewer: record.reviewer,
      reviewedCommit: record.reviewedCommit,
    }
  }
  return {
    state: 'pass',
    reason: 'current independent review PASS',
    reviewer: record.reviewer,
    reviewedCommit: record.reviewedCommit,
  }
}

/** Pick the first candidate callable on this session's effective tool surface. */
export function selectCallableReviewer(
  preferred: ReviewerId,
  isCallable: (tool: string) => boolean,
): CallableReviewer | null {
  for (const reviewer of reviewerCandidates(preferred)) {
    const tool = REVIEWER_TOOLS[reviewer]
    if (isCallable(tool)) return { reviewer, tool, fallback: reviewer !== preferred }
  }
  return null
}

/** Canonical PASS wins; otherwise the session overlay wins over canonical non-PASS state. */
export function resolveEffectiveReviewState(
  canonical: CanonicalReviewState,
  overlay: SessionReviewOverlay | undefined,
): EffectiveReviewState {
  if (canonical === 'pass') return 'pass'
  return overlay ?? canonical
}

/** Explicit overlay transitions; draft/cancelled persist until an explicit retry. */
export function transitionOverlay(
  current: SessionReviewOverlay | undefined,
  action: OverlayAction,
): SessionReviewOverlay | undefined {
  switch (action) {
    case 'start-review':
      return current === undefined || current === 'reviewing' ? 'reviewing' : current
    case 'review-unavailable':
      return current === 'reviewing' || current === undefined ? 'unavailable' : current
    case 'discuss-draft':
      return current === 'unavailable' ? 'draft' : current
    case 'cancel-review':
      return current === 'reviewing' ? 'cancelled' : current
    case 'retry-review':
      return current === 'draft' ||
        current === 'cancelled' ||
        current === 'unavailable' ||
        current === undefined
        ? 'reviewing'
        : current
  }
}

/** Per-session overlay table; a change's overlay in one session never touches another. */
export type SessionOverlayChange =
  | {
      readonly kind: 'transition'
      readonly sessionId: string
      readonly change: string
      readonly overlay: SessionReviewOverlay
    }
  | { readonly kind: 'clear'; readonly sessionId: string; readonly change: string }
  | { readonly kind: 'clear-change'; readonly change: string }

export class SessionOverlayTable {
  readonly #overlays = new Map<string, SessionReviewOverlay>()
  readonly #onChange?: (change: SessionOverlayChange) => void

  constructor(onChange?: (change: SessionOverlayChange) => void) {
    this.#onChange = onChange
  }

  static #key(sessionId: string, change: string): string {
    return `${sessionId}\0${change}`
  }

  get(sessionId: string, change: string): SessionReviewOverlay | undefined {
    return this.#overlays.get(SessionOverlayTable.#key(sessionId, change))
  }

  transition(
    sessionId: string,
    change: string,
    action: OverlayAction,
  ): SessionReviewOverlay | undefined {
    const key = SessionOverlayTable.#key(sessionId, change)
    const next = transitionOverlay(this.#overlays.get(key), action)
    if (next === undefined) {
      this.#overlays.delete(key)
      this.#onChange?.({ kind: 'clear', sessionId, change })
    } else {
      this.#overlays.set(key, next)
      this.#onChange?.({ kind: 'transition', sessionId, change, overlay: next })
    }
    return next
  }

  /** Restore one persisted overlay without notifying the write callback. */
  restore(sessionId: string, change: string, overlay: SessionReviewOverlay): void {
    this.#overlays.set(SessionOverlayTable.#key(sessionId, change), overlay)
  }

  entries(): Array<{
    readonly sessionId: string
    readonly change: string
    readonly overlay: SessionReviewOverlay
  }> {
    return [...this.#overlays.entries()].map(([key, overlay]) => {
      const separator = key.indexOf('\0')
      return {
        sessionId: key.slice(0, separator),
        change: key.slice(separator + 1),
        overlay,
      }
    })
  }

  clearChange(change: string): void {
    const suffix = `\0${change}`
    for (const key of [...this.#overlays.keys()]) {
      if (key.endsWith(suffix)) this.#overlays.delete(key)
    }
    this.#onChange?.({ kind: 'clear-change', change })
  }

  clear(sessionId: string, change: string): void {
    this.#overlays.delete(SessionOverlayTable.#key(sessionId, change))
    this.#onChange?.({ kind: 'clear', sessionId, change })
  }
}

function runGit(
  args: readonly string[],
  cwd: string,
  buffer = false,
): Promise<Buffer | string | null> {
  return new Promise((resolveResult) => {
    execFile(
      'git',
      ['-C', cwd, ...args],
      { encoding: buffer ? 'buffer' : 'utf8', maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        if (error) resolveResult(null)
        else resolveResult(buffer ? (stdout as Buffer) : String(stdout))
      },
    )
  })
}

/** Plan-input digest of one change at a commit; null when the tree cannot be read. */
export async function planInputDigestAtCommit(
  workspace: string,
  change: string,
  commit: string,
): Promise<string | null> {
  const changeRel = `openspec/changes/${change}`
  const resolved = await runGit(['rev-parse', '--verify', `${commit}^{commit}`], workspace)
  if (typeof resolved !== 'string' || resolved.trim() === '') return null
  const commitSha = resolved.trim()
  const list = await runGit(
    ['ls-tree', '-r', '-z', '--name-only', commitSha, '--', changeRel],
    workspace,
  )
  if (list === null) return null
  const files = new Map<string, Uint8Array>()
  for (const fullPath of String(list)
    .split('\0')
    .filter((entry) => entry !== '')) {
    const path = fullPath.replaceAll('\\', '/')
    if (!path.startsWith(`${changeRel}/`)) continue
    const relativePath = path.slice(changeRel.length + 1)
    if (!isPlanInputPath(relativePath)) continue
    const content = await runGit(['show', `${commitSha}:${path}`], workspace, true)
    if (!(content instanceof Buffer)) return null
    files.set(relativePath, content)
  }
  return hashPlanInputs(files)
}

/** Read a change's canonical admission from its working tree, record and Git history. */
export async function readCanonicalAdmission(
  workspace: string,
  change: string,
): Promise<CanonicalAdmission> {
  const changeDir = join(workspace, 'openspec', 'changes', change)
  const collection = await collectPlanInputs(changeDir)
  if (!collection.complete) {
    return { state: 'incomplete', reason: collection.missing.join(', ') }
  }
  const currentDigest = hashPlanInputs(collection.files)
  const recordPath = join(changeDir, 'reviews', 'spec-review.md')
  let record: ReviewRecordParse | null = null
  try {
    record = parseSpecReviewRecord(readFileSync(recordPath, 'utf8'))
  } catch {
    record = null
  }
  const recordRel = `openspec/changes/${change}/reviews/spec-review.md`
  const status = await runGit(['status', '--porcelain', '--', recordRel], workspace)
  const recordCommitted = typeof status === 'string' && status.trim() === '' && record !== null
  if (record === null || !record.ok) {
    return evaluateCanonicalAdmission({
      complete: true,
      currentDigest,
      record,
      recordCommitted: false,
      reviewedDigest: null,
      reviewedCommitResolved: false,
    })
  }
  const resolved = await runGit(
    ['rev-parse', '--verify', `${record.reviewedCommit}^{commit}`],
    workspace,
  )
  const reviewedDigest =
    resolved === null
      ? null
      : await planInputDigestAtCommit(workspace, change, String(resolved).trim())
  return evaluateCanonicalAdmission({
    complete: true,
    currentDigest,
    record,
    recordCommitted,
    reviewedDigest,
    reviewedCommitResolved: resolved !== null && reviewedDigest !== null,
  })
}

/** Read canonical spec-review admission from an archived change folder. */
export async function readArchivedCanonicalAdmission(
  workspace: string,
  archivedName: string,
  change: string,
): Promise<CanonicalAdmission> {
  const changeDir = join(workspace, 'openspec', 'changes', 'archive', archivedName)
  const collection = await collectPlanInputs(changeDir)
  if (!collection.complete) {
    return { state: 'incomplete', reason: collection.missing.join(', ') }
  }
  const currentDigest = hashPlanInputs(collection.files)
  let record: ReviewRecordParse | null = null
  try {
    record = parseSpecReviewRecord(
      await readFile(join(changeDir, 'reviews', 'spec-review.md'), 'utf8'),
    )
  } catch {
    record = null
  }
  if (record === null || !record.ok) {
    return evaluateCanonicalAdmission({
      complete: true,
      currentDigest,
      record,
      recordCommitted: false,
      reviewedDigest: null,
      reviewedCommitResolved: false,
    })
  }
  const recordRel = `openspec/changes/archive/${archivedName}/reviews/spec-review.md`
  const status = await runGit(['status', '--porcelain', '--', recordRel], workspace)
  const recordCommitted = typeof status === 'string' && status.trim() === ''
  const resolved = await runGit(
    ['rev-parse', '--verify', `${record.reviewedCommit}^{commit}`],
    workspace,
  )
  const reviewedDigest =
    resolved === null
      ? null
      : await planInputDigestAtCommit(workspace, change, String(resolved).trim())
  return evaluateCanonicalAdmission({
    complete: true,
    currentDigest,
    record,
    recordCommitted,
    reviewedDigest,
    reviewedCommitResolved: resolved !== null && reviewedDigest !== null,
  })
}

async function archivedImplementationMatches(
  workspace: string,
  change: string,
  archivedName: string,
  commit: string,
): Promise<boolean | null> {
  const activeRel = `openspec/changes/${change}`
  const archiveDir = join(workspace, 'openspec', 'changes', 'archive', archivedName)
  const keep = (relativePath: string): boolean =>
    !isDeliveryEvidencePath(`${activeRel}/${relativePath}`)
  const list = await runGit(
    ['ls-tree', '-r', '-z', '--name-only', commit, '--', activeRel],
    workspace,
  )
  if (list === null) return null
  const committedPaths = String(list)
    .split('\0')
    .filter((path) => path.startsWith(`${activeRel}/`))
    .map((path) => path.slice(activeRel.length + 1))
    .filter(keep)
  for (const relativePath of committedPaths) {
    const committed = await runGit(
      ['show', `${commit}:${activeRel}/${relativePath}`],
      workspace,
      true,
    )
    if (!(committed instanceof Buffer)) return null
    let current: Buffer
    try {
      current = await readFile(join(archiveDir, ...relativePath.split('/')))
    } catch {
      return false
    }
    if (relativePath === 'tasks.md') {
      if (Buffer.compare(normalizeTaskBytes(committed), normalizeTaskBytes(current)) !== 0) {
        return false
      }
    } else if (Buffer.compare(committed, current) !== 0) {
      return false
    }
  }
  const committedSet = new Set(committedPaths)
  const currentFiles = await listFiles(archiveDir, '', keep)
  for (const relativePath of currentFiles) {
    if (!committedSet.has(relativePath)) return false
  }
  const diff = await runGit(['diff', '--name-only', '-z', commit, '--'], workspace)
  if (diff === null) return null
  const archiveRel = `openspec/changes/archive/${archivedName}`
  for (const entry of String(diff)
    .split('\0')
    .filter((path) => path !== '')) {
    const path = normalizePath(entry)
    if (!isImplementationInputPath(path)) continue
    if (
      path === activeRel ||
      path.startsWith(`${activeRel}/`) ||
      path === archiveRel ||
      path.startsWith(`${archiveRel}/`)
    ) {
      continue
    }
    return false
  }
  const untracked = await runGit(['ls-files', '--others', '--exclude-standard', '-z'], workspace)
  if (untracked === null) return null
  for (const entry of String(untracked)
    .split('\0')
    .filter((path) => path !== '')) {
    const path = normalizePath(entry)
    if (!isImplementationInputPath(path)) continue
    if (path === archiveRel || path.startsWith(`${archiveRel}/`)) continue
    return false
  }
  return true
}

/**
 * Archived integration admission compares the reviewed active tree with the
 * working archive folder (so the archive move itself is not a stale change),
 * and checks implementation-input changes outside that folder normally.
 */
export async function readArchivedIntegrationAdmission(
  workspace: string,
  archivedName: string,
  change: string,
): Promise<CanonicalAdmission> {
  const changeDir = join(workspace, 'openspec', 'changes', 'archive', archivedName)
  let record: ReviewRecordParse | null = null
  try {
    record = parseSpecReviewRecord(
      await readFile(join(changeDir, 'reviews', 'integration-review.md'), 'utf8'),
    )
  } catch {
    record = null
  }
  if (record === null) return { state: 'incomplete', reason: 'no integration review record exists' }
  if (!record.ok) return { state: 'pending', reason: record.reason }
  const recordRel = `openspec/changes/archive/${archivedName}/reviews/integration-review.md`
  const status = await runGit(['status', '--porcelain', '--', recordRel], workspace)
  if (!(typeof status === 'string' && status.trim() === '')) {
    return { state: 'pending', reason: 'the review record is not committed' }
  }
  if (record.verdict === 'FINDINGS') {
    return {
      state: 'findings',
      reason: 'blocking review findings remain',
      reviewer: record.reviewer,
      reviewedCommit: record.reviewedCommit,
      findings: record.findings,
    }
  }
  const resolved = await runGit(
    ['rev-parse', '--verify', `${record.reviewedCommit}^{commit}`],
    workspace,
  )
  if (resolved === null) {
    return {
      state: 'pending',
      reason: 'the reviewed commit cannot be resolved or read',
      reviewer: record.reviewer,
      reviewedCommit: record.reviewedCommit,
    }
  }
  const matches = await archivedImplementationMatches(
    workspace,
    change,
    archivedName,
    String(resolved).trim(),
  )
  if (matches === null) {
    return {
      state: 'pending',
      reason: 'the reviewed commit cannot be resolved or read',
      reviewer: record.reviewer,
      reviewedCommit: record.reviewedCommit,
    }
  }
  if (!matches) {
    return {
      state: 'stale',
      reason: 'implementation inputs changed after the reviewed commit',
      reviewer: record.reviewer,
      reviewedCommit: record.reviewedCommit,
    }
  }
  return {
    state: 'pass',
    reason: 'archived integration review PASS',
    reviewer: record.reviewer,
    reviewedCommit: record.reviewedCommit,
  }
}

/**
 * Review records and delivery evidence never make an integration result stale.
 * Everything under a change directory except its plan inputs and approved
 * reference is delivery/bookkeeping evidence.
 */
function isDeliveryEvidencePath(normalized: string): boolean {
  if (/(^|\/)reviews\//u.test(normalized)) return true
  const match = /^openspec\/changes\/(?!archive\/)[^/]+\/(.+)$/u.exec(normalized)
  if (match?.[1] === undefined) return false
  const rest = match[1]
  if (rest === '.openspec.yaml') return false
  if (rest === 'proposal.md' || rest === 'design.md' || rest === 'tasks.md') return false
  if (rest === 'specs' || rest.startsWith('specs/')) return false
  if (rest === 'design/approved' || rest.startsWith('design/approved/')) return false
  return true
}

export function isImplementationInputPath(path: string): boolean {
  const normalized = normalizePath(path)
  return normalized !== '' && !normalized.startsWith('.git/') && !isDeliveryEvidencePath(normalized)
}

async function tasksCheckboxOnlyDiffers(
  workspace: string,
  commit: string,
  path: string,
): Promise<boolean> {
  const before = await runGit(['show', `${commit}:${path}`], workspace, true)
  if (!(before instanceof Buffer)) return false
  let after: Uint8Array
  try {
    after = await readFile(join(workspace, path))
  } catch {
    return false
  }
  return Buffer.compare(normalizeTaskBytes(before), normalizeTaskBytes(after)) === 0
}

/**
 * Read integration-review admission against the reviewed working-tree commit.
 * Currentness is equivalent to an implementation-input digest comparison: every
 * tracked code/test/spec/task-text/asset difference (committed or uncommitted)
 * stales, while `reviews/**`, delivery evidence and checkbox-only task changes
 * are excluded.
 */
export async function readIntegrationAdmission(
  workspace: string,
  change: string,
): Promise<CanonicalAdmission> {
  const changeDir = join(workspace, 'openspec', 'changes', change)
  const recordPath = join(changeDir, 'reviews', 'integration-review.md')
  let record: ReviewRecordParse | null = null
  try {
    record = parseSpecReviewRecord(await readFile(recordPath, 'utf8'))
  } catch {
    record = null
  }
  if (record === null || !record.ok) {
    return evaluateCanonicalAdmission({
      complete: true,
      currentDigest: '',
      record,
      recordCommitted: false,
      reviewedDigest: null,
      reviewedCommitResolved: false,
    })
  }
  const recordRel = `openspec/changes/${change}/reviews/integration-review.md`
  const status = await runGit(['status', '--porcelain', '--', recordRel], workspace)
  const recordCommitted = typeof status === 'string' && status.trim() === ''
  if (!recordCommitted) {
    return evaluateCanonicalAdmission({
      complete: true,
      currentDigest: '',
      record,
      recordCommitted: false,
      reviewedDigest: null,
      reviewedCommitResolved: false,
    })
  }
  const resolved = await runGit(
    ['rev-parse', '--verify', `${record.reviewedCommit}^{commit}`],
    workspace,
  )
  if (resolved === null) {
    return evaluateCanonicalAdmission({
      complete: true,
      currentDigest: '',
      record,
      recordCommitted: true,
      reviewedDigest: null,
      reviewedCommitResolved: false,
    })
  }
  const commit = String(resolved).trim()
  const diff = await runGit(['diff', '--name-only', '-z', commit, '--'], workspace)
  if (diff === null) {
    return evaluateCanonicalAdmission({
      complete: true,
      currentDigest: '',
      record,
      recordCommitted: true,
      reviewedDigest: null,
      reviewedCommitResolved: false,
    })
  }
  let mismatched = false
  for (const entry of String(diff)
    .split('\0')
    .filter((path) => path !== '')) {
    const path = normalizePath(entry)
    if (!isImplementationInputPath(path)) continue
    if (
      /(^|\/)tasks\.md$/u.test(path) &&
      (await tasksCheckboxOnlyDiffers(workspace, commit, path))
    ) {
      continue
    }
    mismatched = true
    break
  }
  if (!mismatched) {
    const untracked = await runGit(['ls-files', '--others', '--exclude-standard', '-z'], workspace)
    if (untracked === null) {
      return evaluateCanonicalAdmission({
        complete: true,
        currentDigest: '',
        record,
        recordCommitted: true,
        reviewedDigest: null,
        reviewedCommitResolved: false,
      })
    }
    for (const entry of String(untracked)
      .split('\0')
      .filter((path) => path !== '')) {
      if (isImplementationInputPath(entry)) {
        mismatched = true
        break
      }
    }
  }
  return evaluateCanonicalAdmission({
    complete: true,
    currentDigest: mismatched ? 'changed' : 'clean',
    record,
    recordCommitted: true,
    reviewedDigest: 'clean',
    reviewedCommitResolved: true,
  })
}
