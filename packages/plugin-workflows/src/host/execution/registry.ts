import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, realpath, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { HostAuth } from '../host-auth.js'
import { LANE_ID } from '../lanes.js'
import {
  CONTINUOUS_EXECUTION_DEFAULTS,
  EMPTY_EXECUTION_REGISTRY,
  type ExecutionChild,
  type ExecutionLane,
  type ExecutionRegistryState,
  type ExecutionSummary,
  type LaneMode,
} from './contracts.js'

/**
 * Repository-wide execution coordination. Every mutation runs under one
 * filesystem lock in the Git common directory and replaces a Host-signed
 * document atomically. Linked worktrees and separate Host processes therefore
 * share one reservation ledger and one capacity count.
 *
 * Durable stops are kept both in the state document and in a separately signed
 * ledger. A missing, stale, malformed or unauthenticated state never presents
 * the repository as free: it reads as a recovery state carrying every verified
 * stop, refuses admissions, and can only be cleared by an explicit recovery
 * after runtime reconciliation.
 */

const STATE_DOMAIN = 'workflows/execution-registry/v1'
const STOPS_DOMAIN = 'workflows/execution-stops/v1'
const LOCK_OWNER = 'owner.json'
const LOCK_RETRY_MS = 10
const LOCK_TIMEOUT_MS = 5_000
const LOCK_STALE_MS = 10_000
const REPLACE_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u

export type ExecutionReservationState =
  | 'reserved'
  | 'active'
  | 'parked'
  | 'relinquished'
  | 'transferred'

export interface ExecutionReservation {
  readonly id: string
  readonly executionId: string
  readonly laneId: string
  readonly ownerSessionId: string
  readonly workspaceId: string
  readonly fingerprint: string
  readonly mode: LaneMode
  readonly paths: readonly string[]
  readonly worktree?: string
  readonly branch?: string
  readonly baseRevision?: string
  readonly scopeRevision: number
  readonly generation: number
  readonly writingLimit: number
  readonly state: ExecutionReservationState
  readonly parentReservationId?: string
  readonly childReservationIds?: readonly string[]
  readonly child?: ExecutionChild
  readonly createdAt: number
  readonly updatedAt: number
}

export interface DurableExecutionStop {
  readonly generation: number
  readonly at: number
}

export interface ExecutionRegistryRecovery {
  readonly required: boolean
  readonly reason?: string
  readonly detectedAt?: number
}

export interface ExecutionRegistryDocument {
  readonly state: ExecutionRegistryState
  readonly reservations: readonly ExecutionReservation[]
  readonly recovery: ExecutionRegistryRecovery
}

export interface ExecutionRegistryReadResult {
  readonly status: 'ok' | 'missing' | 'recovery'
  readonly document: ExecutionRegistryDocument
  readonly stops: Readonly<Record<string, DurableExecutionStop>>
  readonly reason?: string
}

export interface ExecutionRegistryOptions {
  readonly auth: HostAuth
  readonly clock?: () => number
  readonly lock?: {
    readonly timeoutMs?: number
    readonly pollMs?: number
  }
}

export interface ExecutionRegistryMutationContext {
  readonly now: number
  readonly nextGeneration: number
}

export class ExecutionRegistryError extends Error {
  override readonly name: string = 'ExecutionRegistryError'
}

export class ExecutionRegistryRecoveryError extends ExecutionRegistryError {
  override readonly name = 'ExecutionRegistryRecoveryError'
  readonly reason: string

  constructor(reason: string) {
    super(`execution registry requires recovery: ${reason}`)
    this.reason = reason
  }
}

export type ExecutionPathCheck =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly reason: string }

function foldPath(value: string): string {
  const unified = resolve(value).replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

/** Apply the repository path spelling used for equality on this platform. */
export function executionPathKey(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path
}

/** Canonicalize one repository-relative write path; aliases fold to one spelling. */
export function canonicalExecutionPath(value: string): ExecutionPathCheck {
  if (typeof value !== 'string' || value.trim() === '' || value.includes('\0')) {
    return { ok: false, reason: 'a permitted path must be a non-empty string' }
  }
  const unified = value.replaceAll('\\', '/')
  if (
    unified.startsWith('/') ||
    unified.startsWith('//') ||
    /^[A-Za-z]:/u.test(unified) ||
    unified.startsWith('~')
  ) {
    return { ok: false, reason: 'a permitted path must be repository-relative' }
  }
  const segments: string[] = []
  for (const segment of unified.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (segments.length === 0) {
        return { ok: false, reason: 'a permitted path must not escape the repository' }
      }
      segments.pop()
      continue
    }
    if (segment.includes(':')) {
      return { ok: false, reason: 'a permitted path must not contain a drive or stream alias' }
    }
    if (segment.toLowerCase() === '.git') {
      return { ok: false, reason: 'a permitted path must not target Git metadata' }
    }
    segments.push(segment)
  }
  if (segments.length === 0) {
    return { ok: false, reason: 'a permitted path must name a repository entry' }
  }
  return { ok: true, path: segments.join('/') }
}

export function canonicalExecutionPaths(
  values: readonly string[],
):
  | { readonly ok: true; readonly paths: readonly string[] }
  | { readonly ok: false; readonly reason: string } {
  const seen = new Set<string>()
  const paths: string[] = []
  for (const value of values) {
    const checked = canonicalExecutionPath(value)
    if (!checked.ok) return checked
    const key = executionPathKey(checked.path)
    if (seen.has(key)) continue
    seen.add(key)
    paths.push(checked.path)
  }
  return { ok: true, paths: paths.sort((left, right) => left.localeCompare(right)) }
}

/** Segment-boundary overlap: `src` owns `src/a.ts` but never `src-other`. */
export function executionPathsOverlap(left: string, right: string): boolean {
  const a = executionPathKey(left)
  const b = executionPathKey(right)
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function hasStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function isValidStopMap(value: unknown): value is Record<string, DurableExecutionStop> {
  if (!isRecord(value)) return false
  return Object.entries(value).every(
    ([id, entry]) =>
      id !== '' &&
      isRecord(entry) &&
      isNonNegativeInteger(entry.generation) &&
      isFiniteNumber(entry.at),
  )
}

function isValidReservation(value: unknown): value is ExecutionReservation {
  if (!isRecord(value)) return false
  if (
    typeof value.id !== 'string' ||
    value.id === '' ||
    typeof value.executionId !== 'string' ||
    value.executionId === '' ||
    typeof value.laneId !== 'string' ||
    value.laneId === '' ||
    typeof value.ownerSessionId !== 'string' ||
    typeof value.workspaceId !== 'string' ||
    typeof value.fingerprint !== 'string' ||
    (value.mode !== 'read' && value.mode !== 'write') ||
    !hasStringArray(value.paths) ||
    !value.paths.every((path) => {
      const checked = canonicalExecutionPath(path)
      return checked.ok && checked.path === path
    }) ||
    !isNonNegativeInteger(value.scopeRevision) ||
    !isNonNegativeInteger(value.generation) ||
    !isPositiveInteger(value.writingLimit) ||
    !isFiniteNumber(value.createdAt) ||
    !isFiniteNumber(value.updatedAt) ||
    !(
      value.state === 'reserved' ||
      value.state === 'active' ||
      value.state === 'parked' ||
      value.state === 'relinquished' ||
      value.state === 'transferred'
    )
  ) {
    return false
  }
  for (const optional of ['worktree', 'branch', 'baseRevision', 'parentReservationId']) {
    if (value[optional] !== undefined && typeof value[optional] !== 'string') return false
  }
  if (value.childReservationIds !== undefined && !hasStringArray(value.childReservationIds)) {
    return false
  }
  if (value.child !== undefined && !isRecord(value.child)) return false
  return true
}

function validateReservations(value: unknown): readonly ExecutionReservation[] | undefined {
  if (!Array.isArray(value)) return undefined
  const reservations: ExecutionReservation[] = []
  const ids = new Set<string>()
  const liveLanes = new Set<string>()
  for (const entry of value) {
    if (!isValidReservation(entry)) return undefined
    if (ids.has(entry.id)) return undefined
    ids.add(entry.id)
    if (entry.state === 'reserved' || entry.state === 'active' || entry.state === 'parked') {
      const lane = `${entry.executionId}\0${entry.laneId}`
      if (liveLanes.has(lane)) return undefined
      liveLanes.add(lane)
    }
    reservations.push(entry)
  }
  return reservations
}

const EXECUTION_STATES = new Set([
  'planning',
  'running',
  'blocked',
  'recovering',
  'stopping',
  'stopped',
  'completed',
  'failed',
])

const LANE_STATES = new Set([
  'planned',
  'ready',
  'capacity_wait',
  'reserved',
  'preparing',
  'starting',
  'running',
  'blocked',
  'awaiting_review',
  'needs_correction',
  'awaiting_integration',
  'recovering',
  'completed',
  'failed',
  'cancelled',
])

function isExecutionSummary(value: unknown, id: string): value is ExecutionSummary {
  return (
    isRecord(value) &&
    value.executionId === id &&
    typeof value.state === 'string' &&
    EXECUTION_STATES.has(value.state) &&
    typeof value.authorizationId === 'string' &&
    typeof value.rootSessionId === 'string' &&
    typeof value.workspaceId === 'string' &&
    typeof value.repositoryId === 'string' &&
    isNonNegativeInteger(value.scopeRevision) &&
    isNonNegativeInteger(value.generation) &&
    isNonNegativeInteger(value.cancellationGeneration) &&
    isPositiveInteger(value.writingLimit) &&
    isPositiveInteger(value.maxWriteLanes) &&
    typeof value.completion === 'string' &&
    typeof value.parallel === 'boolean' &&
    Array.isArray(value.outcomes) &&
    Array.isArray(value.units) &&
    Array.isArray(value.lanes) &&
    Array.isArray(value.assessmentsDue) &&
    Array.isArray(value.bottleneckIds)
  )
}

function isExecutionLane(value: unknown, id: string): value is ExecutionLane {
  return (
    isRecord(value) &&
    value.id === id &&
    typeof value.executionId === 'string' &&
    typeof value.unitId === 'string' &&
    typeof value.state === 'string' &&
    LANE_STATES.has(value.state) &&
    (value.kind === 'plan' ||
      value.kind === 'adhoc' ||
      value.kind === 'child' ||
      value.kind === 'lead') &&
    (value.mode === 'read' || value.mode === 'write') &&
    hasStringArray(value.taskCoverage) &&
    hasStringArray(value.paths) &&
    hasStringArray(value.dependencies) &&
    typeof value.fingerprint === 'string'
  )
}

function isValidRegistryState(value: unknown): value is ExecutionRegistryState {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !isNonNegativeInteger(value.generation) ||
    !isRecord(value.executions) ||
    !isRecord(value.authorizations) ||
    !isRecord(value.lanes) ||
    !isRecord(value.assignments) ||
    !isRecord(value.triggers) ||
    !isRecord(value.assessments) ||
    !isRecord(value.bottlenecks) ||
    !isRecord(value.waits) ||
    !isValidStopMap(value.stopped)
  ) {
    return false
  }
  if (value.changeLeads !== undefined) {
    if (!isRecord(value.changeLeads)) return false
    for (const [change, entry] of Object.entries(value.changeLeads)) {
      if (
        !isRecord(entry) ||
        entry.change !== change ||
        typeof entry.assignmentId !== 'string' ||
        typeof entry.canonicalWorkspace !== 'string' ||
        typeof entry.branch !== 'string' ||
        !isNonNegativeInteger(entry.generation) ||
        entry.generation < 1 ||
        typeof entry.state !== 'string' ||
        typeof entry.delivery !== 'object' ||
        entry.delivery === null ||
        !hasStringArray(entry.obligations) ||
        !hasStringArray(entry.completedOperations)
      ) {
        return false
      }
    }
  }
  if (value.changeDependencies !== undefined && !isRecord(value.changeDependencies)) {
    return false
  }
  if (value.integrationBatches !== undefined) {
    if (!isRecord(value.integrationBatches)) return false
    for (const entry of Object.values(value.integrationBatches)) {
      if (
        !isRecord(entry) ||
        typeof entry.batchId !== 'string' ||
        typeof entry.frozenRevision !== 'string' ||
        !Array.isArray(entry.candidates) ||
        !isNonNegativeInteger(entry.gateRequests)
      ) {
        return false
      }
    }
  }
  for (const [id, entry] of Object.entries(value.executions)) {
    if (!isExecutionSummary(entry, id)) return false
  }
  for (const [id, entry] of Object.entries(value.lanes)) {
    if (!isExecutionLane(entry, id)) return false
  }
  for (const [id, entry] of Object.entries(value.assignments)) {
    if (!isRecord(entry) || entry.assignmentId !== id || typeof entry.executionId !== 'string') {
      return false
    }
  }
  for (const entry of Object.values(value.triggers)) {
    if (!Array.isArray(entry)) return false
  }
  for (const entry of Object.values(value.assessments)) {
    if (!Array.isArray(entry)) return false
  }
  for (const entry of Object.values(value.bottlenecks)) {
    if (!Array.isArray(entry)) return false
  }
  return true
}

interface StoredRecovery {
  readonly required: boolean
  readonly reason: string
  readonly detectedAt: number
}

interface StoredStateEnvelope {
  readonly v: 1
  readonly repositoryId: string
  readonly state: ExecutionRegistryState
  readonly reservations: readonly ExecutionReservation[]
  readonly recovery: StoredRecovery
  readonly signature: string
}

interface StoredStopsEnvelope {
  readonly v: 1
  readonly repositoryId: string
  readonly generation: number
  readonly stopped: Readonly<Record<string, DurableExecutionStop>>
  readonly signature: string
}

export interface ExecutionCoordinationPaths {
  readonly commonDir: string
  readonly repositoryId: string
  readonly directory: string
  readonly state: string
  readonly backup: string
  readonly stops: string
  readonly lock: string
}

function runGit(
  cwd: string,
  args: readonly string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) => {
    execFile(
      'git',
      ['-C', cwd, ...args],
      { windowsHide: true, timeout: 15_000 },
      (error, stdout, stderr) => {
        const code =
          error === null
            ? 0
            : typeof (error as { code?: unknown }).code === 'number'
              ? (error as { code: number }).code
              : 1
        done({
          code,
          stdout: stdout.trim(),
          stderr: stderr.trim(),
        })
      },
    )
  })
}

/** Resolve the canonical Git common directory shared by every linked worktree. */
export async function resolveGitCommonDir(workspace: string): Promise<string> {
  const result = await runGit(workspace, [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ])
  if (result.code !== 0 || result.stdout === '') {
    throw new ExecutionRegistryError(
      `the git common directory could not be resolved: ${result.stderr || 'not a git repository'}`,
    )
  }
  try {
    return await realpath(result.stdout)
  } catch (error) {
    throw new ExecutionRegistryError(
      `the git common directory could not be resolved: ${String(error)}`,
    )
  }
}

export async function executionCoordinationPaths(
  workspace: string,
): Promise<ExecutionCoordinationPaths> {
  const commonDir = await resolveGitCommonDir(workspace)
  const directory = join(commonDir, 'dsh-studio', 'execution')
  return {
    commonDir,
    repositoryId: foldPath(commonDir),
    directory,
    state: join(directory, 'state.json'),
    backup: join(directory, 'state.backup.json'),
    stops: join(directory, 'stops.json'),
    lock: join(directory, 'state.lock'),
  }
}

const queues = new Map<string, Promise<unknown>>()

function serialize<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve()
  const next = previous.then(action, action)
  queues.set(
    key,
    next.catch(() => undefined),
  )
  return next
}

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds))

async function ownerPid(lock: string): Promise<number | undefined> {
  try {
    const raw: unknown = JSON.parse(await readFile(join(lock, LOCK_OWNER), 'utf8'))
    if (!isRecord(raw)) return undefined
    const pid = raw.pid
    return typeof pid === 'number' && Number.isInteger(pid) && pid > 0 ? pid : undefined
  } catch {
    return undefined
  }
}

async function lockIsAbandoned(lock: string): Promise<boolean> {
  const pid = await ownerPid(lock)
  if (pid !== undefined) {
    if (pid === process.pid) return false
    try {
      process.kill(pid, 0)
      return false
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH'
    }
  }
  try {
    const info = await stat(lock)
    return Date.now() - info.mtimeMs > LOCK_STALE_MS
  } catch {
    return false
  }
}

async function lockToken(lock: string): Promise<string | undefined> {
  try {
    const raw: unknown = JSON.parse(await readFile(join(lock, LOCK_OWNER), 'utf8'))
    if (!isRecord(raw) || typeof raw.token !== 'string') return undefined
    return raw.token
  } catch {
    return undefined
  }
}

async function claimIsAbandoned(claim: string): Promise<boolean> {
  const pid = await ownerPid(claim)
  if (pid !== undefined) {
    if (pid === process.pid) return false
    try {
      process.kill(pid, 0)
      return false
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH'
    }
  }
  try {
    const info = await stat(claim)
    return Date.now() - info.mtimeMs > LOCK_STALE_MS
  } catch {
    return false
  }
}

async function releaseClaim(claim: string, token: string): Promise<void> {
  if ((await lockToken(claim)) !== token) return
  const released = `${claim}.released.${token}`
  try {
    await rename(claim, released)
    await rm(released, { recursive: true, force: true })
  } catch {
    // A successor already replaced the claim; it releases its own.
  }
}

async function acquireLock(
  lock: string,
  options: ExecutionRegistryOptions,
): Promise<() => Promise<void>> {
  const pollMs = options.lock?.pollMs ?? LOCK_RETRY_MS
  const timeoutMs = options.lock?.timeoutMs ?? LOCK_TIMEOUT_MS
  const token = `${String(process.pid)}-${randomUUID()}`
  const staged = `${lock}.${token}.tmp`
  await mkdir(dirname(lock), { recursive: true, mode: 0o700 })
  await mkdir(staged)
  try {
    await open(join(staged, LOCK_OWNER), 'wx', 0o600).then(async (handle) => {
      try {
        await handle.writeFile(JSON.stringify({ token, pid: process.pid, at: Date.now() }), 'utf8')
      } finally {
        await handle.close()
      }
    })
  } catch (error) {
    await rm(staged, { recursive: true, force: true })
    throw new ExecutionRegistryError(
      `the execution registry lock could not be staged: ${String(error)}`,
    )
  }
  const release = async (): Promise<void> => {
    const pid = await ownerPid(lock)
    if (pid !== process.pid) return
    let raw: unknown
    try {
      raw = JSON.parse(await readFile(join(lock, LOCK_OWNER), 'utf8'))
    } catch {
      return
    }
    if (!isRecord(raw) || raw.token !== token) return
    const released = `${lock}.released.${token}`
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        await rename(lock, released)
        await rm(released, { recursive: true, force: true })
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES' || code === 'ENOTEMPTY') {
          await sleep(5)
          continue
        }
        return
      }
    }
  }
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      await rename(staged, lock)
      return release
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'ENOTEMPTY' && code !== 'EACCES') {
        await rm(staged, { recursive: true, force: true })
        throw new ExecutionRegistryError(
          `the execution registry lock could not be taken: ${String(error)}`,
        )
      }
      if (await lockIsAbandoned(lock)) {
        // Reclaiming a dead lock is itself serialized by an exclusive claim,
        // and the owner is rechecked under that claim: two sessions that saw
        // the dead lock must not let the second remove the first's new lock.
        const claim = `${lock}.reclaim`
        const stagedClaim = `${claim}.${token}.tmp`
        let held = false
        try {
          await mkdir(stagedClaim)
          await open(join(stagedClaim, LOCK_OWNER), 'wx', 0o600).then(async (handle) => {
            try {
              await handle.writeFile(
                JSON.stringify({ token, pid: process.pid, at: Date.now() }),
                'utf8',
              )
            } finally {
              await handle.close()
            }
          })
          await rename(stagedClaim, claim)
          held = true
        } catch {
          await rm(stagedClaim, { recursive: true, force: true }).catch(() => undefined)
          if (await claimIsAbandoned(claim)) {
            const observed = await lockToken(claim)
            const staleClaim = `${claim}.stale.${token}.${randomUUID()}`
            try {
              await rename(claim, staleClaim)
              const moved = await lockToken(staleClaim)
              if (moved !== observed) {
                await rename(staleClaim, claim).catch(() => undefined)
              } else {
                await rm(staleClaim, { recursive: true, force: true })
              }
            } catch {
              // A sibling reclaimer already handled or replaced the claim.
            }
          }
        }
        if (held) {
          try {
            if (await lockIsAbandoned(lock)) {
              const observed = await lockToken(lock)
              const dead = `${lock}.dead.${token}.${randomUUID()}`
              try {
                await rename(lock, dead)
                const moved = await lockToken(dead)
                if (moved !== observed) {
                  await rename(dead, lock).catch(() => undefined)
                } else {
                  await rm(dead, { recursive: true, force: true })
                }
              } catch {
                // The lock changed under the claim; the next attempt rechecks.
              }
            }
          } finally {
            await releaseClaim(claim, token)
          }
          continue
        }
      }
      if (Date.now() >= deadline) {
        await rm(staged, { recursive: true, force: true })
        throw new ExecutionRegistryError('the execution registry lock is held by another process')
      }
      await sleep(pollMs)
    }
  }
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code === undefined || !REPLACE_RETRY_CODES.has(code) || attempt >= 11) throw error
      await sleep(Math.min(80, 4 * 2 ** attempt))
    }
  }
}

async function atomicWrite(path: string, text: string): Promise<void> {
  const temporary = `${path}.${String(process.pid)}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(text, 'utf8')
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => undefined)
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
  await handle.close()
  try {
    await renameWithRetry(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

type FileRead =
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid'; readonly reason: string }
  | { readonly kind: 'ok'; readonly value: unknown }

async function readJsonFile(path: string): Promise<FileRead> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' }
    return { kind: 'invalid', reason: `could not read ${path}: ${String(error)}` }
  }
  try {
    return { kind: 'ok', value: JSON.parse(text) as unknown }
  } catch {
    return { kind: 'invalid', reason: 'the record is not valid JSON' }
  }
}

function parseStateEnvelope(
  raw: unknown,
  repositoryId: string,
  auth: HostAuth,
):
  | { readonly ok: true; readonly envelope: StoredStateEnvelope }
  | { readonly ok: false; readonly reason: string; readonly unauthenticated?: boolean } {
  if (!isRecord(raw)) return { ok: false, reason: 'the state record is not an object' }
  const { signature, ...rest } = raw
  if (
    raw.v !== 1 ||
    typeof raw.repositoryId !== 'string' ||
    raw.repositoryId !== repositoryId ||
    typeof signature !== 'string'
  ) {
    return {
      ok: false,
      reason: 'the state record is unsigned or belongs to another repository',
      ...(raw.repositoryId !== repositoryId || typeof signature !== 'string'
        ? { unauthenticated: true }
        : {}),
    }
  }
  const payload = {
    v: raw.v,
    repositoryId: raw.repositoryId,
    state: raw.state,
    reservations: raw.reservations,
    recovery: raw.recovery,
  }
  if (!auth.verify(STATE_DOMAIN, payload, signature)) {
    return { ok: false, reason: 'the state record failed authentication', unauthenticated: true }
  }
  if (
    !isRecord(raw.recovery) ||
    typeof raw.recovery.required !== 'boolean' ||
    typeof raw.recovery.reason !== 'string' ||
    !isFiniteNumber(raw.recovery.detectedAt)
  ) {
    return { ok: false, reason: 'the state recovery marker is malformed' }
  }
  if (!isValidRegistryState(raw.state)) {
    return { ok: false, reason: 'the execution state is malformed' }
  }
  const reservations = validateReservations(raw.reservations)
  if (reservations === undefined) {
    return { ok: false, reason: 'the reservation list is malformed' }
  }
  // `rest` prevents an ignored extra field from hiding a shape mismatch.
  void rest
  return {
    ok: true,
    envelope: {
      v: 1,
      repositoryId: raw.repositoryId,
      state: raw.state,
      reservations,
      recovery: {
        required: raw.recovery.required,
        reason: raw.recovery.reason,
        detectedAt: raw.recovery.detectedAt,
      },
      signature,
    },
  }
}

function parseStopsEnvelope(
  raw: unknown,
  repositoryId: string,
  auth: HostAuth,
):
  | { readonly ok: true; readonly envelope: StoredStopsEnvelope }
  | { readonly ok: false; readonly reason: string; readonly unauthenticated?: boolean } {
  if (!isRecord(raw)) return { ok: false, reason: 'the stop ledger is not an object' }
  const { signature, ...rest } = raw
  if (
    typeof raw.repositoryId !== 'string' ||
    raw.repositoryId !== repositoryId ||
    typeof signature !== 'string'
  ) {
    return {
      ok: false,
      reason: 'the durable stop ledger is malformed',
      unauthenticated: true,
    }
  }
  if (raw.v !== 1 || !isNonNegativeInteger(raw.generation) || !isValidStopMap(raw.stopped)) {
    return { ok: false, reason: 'the durable stop ledger is malformed' }
  }
  const payload = {
    v: raw.v,
    repositoryId: raw.repositoryId,
    generation: raw.generation,
    stopped: raw.stopped,
  }
  if (!auth.verify(STOPS_DOMAIN, payload, signature)) {
    return {
      ok: false,
      reason: 'the durable stop ledger failed authentication',
      unauthenticated: true,
    }
  }
  void rest
  return {
    ok: true,
    envelope: {
      v: 1,
      repositoryId: raw.repositoryId,
      generation: raw.generation,
      stopped: raw.stopped as Record<string, DurableExecutionStop>,
      signature,
    },
  }
}

function mergeStops(
  sources: readonly (Readonly<Record<string, DurableExecutionStop>> | undefined)[],
): {
  readonly stopped: Readonly<Record<string, DurableExecutionStop>>
  readonly conflict: boolean
} {
  const stopped: Record<string, DurableExecutionStop> = {}
  let conflict = false
  for (const source of sources) {
    if (source === undefined) continue
    for (const [id, entry] of Object.entries(source)) {
      const current = stopped[id]
      if (current === undefined || entry.generation > current.generation) {
        stopped[id] = { generation: entry.generation, at: entry.at }
      } else if (entry.generation === current.generation && entry.at !== current.at) {
        conflict = true
        if (entry.at > current.at) stopped[id] = { generation: entry.generation, at: entry.at }
      }
    }
  }
  return { stopped, conflict }
}

function sameStops(
  left: Readonly<Record<string, DurableExecutionStop>>,
  right: Readonly<Record<string, DurableExecutionStop>>,
): boolean {
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every((key) => {
    const a = left[key]
    const b = right[key]
    return a !== undefined && b !== undefined && a.generation === b.generation && a.at === b.at
  })
}

function cloneRegistryState(state: ExecutionRegistryState): ExecutionRegistryState {
  return structuredClone(state)
}

function emptyState(): ExecutionRegistryState {
  return cloneRegistryState(EMPTY_EXECUTION_REGISTRY)
}

function serializeEnvelope(envelope: StoredStateEnvelope | StoredStopsEnvelope): string {
  return `${JSON.stringify(envelope, null, 2)}\n`
}

interface LockedInspection {
  readonly status: 'ok' | 'missing' | 'recovery'
  readonly document: ExecutionRegistryDocument
  readonly stops: Readonly<Record<string, DurableExecutionStop>>
  readonly reason?: string
  readonly ledger?: StoredStopsEnvelope
  readonly primaryIssue?: string
  readonly ledgerIssue?: string
  readonly backupIssue?: string
  readonly stateVerified: boolean
  readonly stopsVerified: boolean
  readonly authFailure: boolean
}

async function inspectLocked(
  paths: ExecutionCoordinationPaths,
  options: ExecutionRegistryOptions,
): Promise<LockedInspection> {
  const clock = options.clock ?? Date.now
  const primaryRead = await readJsonFile(paths.state)
  const backupRead = await readJsonFile(paths.backup)
  const ledgerRead = await readJsonFile(paths.stops)

  let primary: StoredStateEnvelope | undefined
  let primaryIssue: string | undefined
  let authFailure = false
  if (primaryRead.kind === 'ok') {
    const parsed = parseStateEnvelope(primaryRead.value, paths.repositoryId, options.auth)
    if (parsed.ok) primary = parsed.envelope
    else {
      primaryIssue = parsed.reason
      if (parsed.unauthenticated === true) authFailure = true
    }
  } else if (primaryRead.kind === 'missing') {
    primaryIssue = 'the state file is missing'
  } else {
    primaryIssue = primaryRead.reason
  }

  let backup: StoredStateEnvelope | undefined
  let backupIssue: string | undefined
  if (backupRead.kind === 'ok') {
    const parsed = parseStateEnvelope(backupRead.value, paths.repositoryId, options.auth)
    if (parsed.ok) backup = parsed.envelope
    else {
      backupIssue = parsed.reason
      if (parsed.unauthenticated === true) authFailure = true
    }
  } else if (backupRead.kind === 'invalid') {
    backupIssue = backupRead.reason
  }

  let ledger: StoredStopsEnvelope | undefined
  let ledgerIssue: string | undefined
  if (ledgerRead.kind === 'ok') {
    const parsed = parseStopsEnvelope(ledgerRead.value, paths.repositoryId, options.auth)
    if (parsed.ok) ledger = parsed.envelope
    else {
      ledgerIssue = parsed.reason
      if (parsed.unauthenticated === true) authFailure = true
    }
  } else if (ledgerRead.kind === 'invalid') {
    ledgerIssue = ledgerRead.reason
  }

  let status: 'ok' | 'missing' | 'recovery' = 'ok'
  let reason: string | undefined
  let baseState: ExecutionRegistryState
  let baseReservations: readonly ExecutionReservation[]

  if (primary !== undefined) {
    baseState = primary.state
    baseReservations = primary.reservations
    if (primary.recovery.required) {
      status = 'recovery'
      reason = primary.recovery.reason || 'the state record is marked for recovery'
    } else if (backup !== undefined && backup.state.generation > primary.state.generation) {
      status = 'recovery'
      reason = 'the signed execution backup is newer than the state file'
      baseState = backup.state
      baseReservations = backup.reservations
    } else if (ledger !== undefined && ledger.generation > primary.state.generation) {
      status = 'recovery'
      reason = 'the execution state is stale relative to the durable stop ledger'
    }
  } else if (
    primaryRead.kind === 'missing' &&
    backupRead.kind === 'missing' &&
    ledgerRead.kind === 'missing'
  ) {
    status = 'missing'
    baseState = emptyState()
    baseReservations = []
  } else {
    status = 'recovery'
    reason = primaryIssue ?? 'the execution state could not be authenticated'
    if (backup !== undefined) {
      baseState = backup.state
      baseReservations = backup.reservations
    } else {
      baseState = emptyState()
      baseReservations = []
    }
  }

  if (ledgerIssue !== undefined && status === 'ok') {
    status = 'recovery'
    reason = ledgerIssue
  }
  const merged = mergeStops([baseState.stopped, ledger?.stopped])
  if (merged.conflict && status === 'ok') {
    status = 'recovery'
    reason = 'the durable stop records conflict'
  }
  if (!sameStops(baseState.stopped, merged.stopped) && status === 'ok') {
    status = 'recovery'
    reason = 'the execution state is stale relative to authenticated durable stops'
  }

  const recovery: ExecutionRegistryRecovery =
    status === 'recovery'
      ? {
          required: true,
          reason: reason ?? 'the execution registry requires recovery',
          detectedAt: clock(),
        }
      : { required: false }
  const state: ExecutionRegistryState = {
    ...baseState,
    stopped: merged.stopped,
  }
  return {
    status,
    document: { state, reservations: baseReservations, recovery },
    stops: merged.stopped,
    ...(reason === undefined ? {} : { reason }),
    ...(ledger === undefined ? {} : { ledger }),
    ...(primaryIssue === undefined ? {} : { primaryIssue }),
    ...(ledgerIssue === undefined ? {} : { ledgerIssue }),
    ...(backupIssue === undefined ? {} : { backupIssue }),
    stateVerified: primary !== undefined || backup !== undefined,
    stopsVerified: ledger !== undefined || ledgerRead.kind === 'missing',
    authFailure,
  }
}

async function withRegistryLock<T>(
  workspace: string,
  options: ExecutionRegistryOptions,
  action: (paths: ExecutionCoordinationPaths) => Promise<T>,
): Promise<T> {
  if (!(options.auth instanceof HostAuth)) {
    throw new ExecutionRegistryError('execution registry options require HostAuth')
  }
  const paths = await executionCoordinationPaths(workspace)
  return serialize(paths.directory, async () => {
    await mkdir(paths.directory, { recursive: true, mode: 0o700 })
    let canonicalDirectory: string
    try {
      canonicalDirectory = await realpath(paths.directory)
    } catch (error) {
      throw new ExecutionRegistryError(
        `the execution state directory cannot be resolved: ${String(error)}`,
      )
    }
    if (foldPath(canonicalDirectory) !== foldPath(paths.directory)) {
      throw new ExecutionRegistryError(
        'the execution state directory escapes the Git common directory',
      )
    }
    const release = await acquireLock(paths.lock, options)
    try {
      return await action(paths)
    } finally {
      await release()
    }
  })
}

function makeStateEnvelope(
  paths: ExecutionCoordinationPaths,
  auth: HostAuth,
  state: ExecutionRegistryState,
  reservations: readonly ExecutionReservation[],
  recovery: StoredRecovery,
): StoredStateEnvelope {
  const body = {
    v: 1 as const,
    repositoryId: paths.repositoryId,
    state,
    reservations,
    recovery,
  }
  return { ...body, signature: auth.sign(STATE_DOMAIN, body) }
}

function makeStopsEnvelope(
  paths: ExecutionCoordinationPaths,
  auth: HostAuth,
  generation: number,
  stopped: Readonly<Record<string, DurableExecutionStop>>,
): StoredStopsEnvelope {
  const body = {
    v: 1 as const,
    repositoryId: paths.repositoryId,
    generation,
    stopped,
  }
  return { ...body, signature: auth.sign(STOPS_DOMAIN, body) }
}

async function commitLocked(
  paths: ExecutionCoordinationPaths,
  options: ExecutionRegistryOptions,
  loaded: LockedInspection,
  proposed: ExecutionRegistryDocument,
  mergedStops: Readonly<Record<string, DurableExecutionStop>>,
): Promise<ExecutionRegistryDocument> {
  const state: ExecutionRegistryState = {
    ...proposed.state,
    version: 1,
    stopped: mergedStops,
  }
  const recovery: StoredRecovery = { required: false, reason: '', detectedAt: 0 }
  const envelope = makeStateEnvelope(paths, options.auth, state, proposed.reservations, recovery)
  const changedStops = !sameStops(loaded.stops, mergedStops)
  if (changedStops || loaded.ledger === undefined) {
    const ledger = makeStopsEnvelope(paths, options.auth, state.generation, mergedStops)
    await atomicWrite(paths.stops, serializeEnvelope(ledger))
  }
  // Keep a second signed copy of the latest committed document so a deleted or
  // corrupted primary still carries active reservations and durable stops.
  await atomicWrite(paths.backup, serializeEnvelope(envelope))
  await atomicWrite(paths.state, serializeEnvelope(envelope))
  return {
    state,
    reservations: proposed.reservations,
    recovery: { required: false },
  }
}

function writingCharges(reservations: readonly ExecutionReservation[]): number {
  return reservations.filter(
    (entry) => entry.mode === 'write' && (entry.state === 'reserved' || entry.state === 'active'),
  ).length
}

function holdsOwnership(reservation: ExecutionReservation): boolean {
  return (
    reservation.state === 'reserved' ||
    reservation.state === 'active' ||
    reservation.state === 'parked'
  )
}

function sameReservationIdentity(
  existing: ExecutionReservation,
  input: ReserveExecutionLaneInput,
  paths: readonly string[],
): boolean {
  const existingPaths = canonicalExecutionPaths(existing.paths)
  return (
    existing.fingerprint === input.fingerprint &&
    existing.ownerSessionId === input.ownerSessionId &&
    existing.workspaceId === input.workspaceId &&
    existing.mode === input.mode &&
    existing.scopeRevision === input.scopeRevision &&
    existing.generation === input.generation &&
    (existing.worktree ?? '') === (input.worktree ?? '') &&
    (existing.branch ?? '') === (input.branch ?? '') &&
    (existing.baseRevision ?? '') === (input.baseRevision ?? '') &&
    existingPaths.ok &&
    existingPaths.paths.length === paths.length &&
    existingPaths.paths.every((path, index) => path === paths[index])
  )
}

function writeOwnershipConflict(
  candidate: {
    readonly laneId: string
    readonly worktree?: string
    readonly branch?: string
    readonly paths: readonly string[]
  },
  other: ExecutionReservation,
): string | undefined {
  if (other.mode !== 'write' || !holdsOwnership(other)) return undefined
  if (other.laneId === candidate.laneId) {
    return `lane "${candidate.laneId}" is already owned by execution "${other.executionId}"`
  }
  if (
    candidate.worktree !== undefined &&
    other.worktree !== undefined &&
    foldPath(candidate.worktree) === foldPath(other.worktree)
  ) {
    return `the worktree root is already owned by lane "${other.laneId}"`
  }
  if (candidate.branch !== undefined && other.branch === candidate.branch) {
    return `the branch is already owned by lane "${other.laneId}"`
  }
  for (const path of candidate.paths) {
    for (const owned of other.paths) {
      if (executionPathsOverlap(path, owned)) {
        return `path "${path}" overlaps lane "${other.laneId}" ownership of "${owned}"`
      }
    }
  }
  return undefined
}

export interface ReserveExecutionLaneInput {
  readonly executionId: string
  readonly laneId: string
  readonly ownerSessionId: string
  readonly workspaceId: string
  readonly fingerprint: string
  readonly mode: LaneMode
  readonly paths: readonly string[]
  readonly scopeRevision: number
  readonly generation: number
  readonly writingLimit?: number
  readonly worktree?: string
  readonly branch?: string
  readonly baseRevision?: string
}

export type ReservationFailureCode =
  | 'INVALID'
  | 'CONFLICT'
  | 'CAPACITY'
  | 'STOPPED'
  | 'RELINQUISHMENT_REQUIRED'
  | 'RECOVERY_REQUIRED'

export type ReservationResult<T extends object = object> =
  | ({
      readonly ok: true
      readonly document: ExecutionRegistryDocument
    } & T)
  | {
      readonly ok: false
      readonly code: ReservationFailureCode
      readonly reason: string
      readonly document?: ExecutionRegistryDocument
    }

/** Atomically reserve one lane, its exclusive write paths and its capacity charge. */
export async function reserveExecutionLane(
  workspace: string,
  options: ExecutionRegistryOptions,
  input: ReserveExecutionLaneInput,
): Promise<ReservationResult<{ readonly reservation: ExecutionReservation }>> {
  if (
    !IDENTIFIER.test(input.executionId) ||
    !LANE_ID.test(input.laneId) ||
    typeof input.fingerprint !== 'string' ||
    input.fingerprint === '' ||
    typeof input.ownerSessionId !== 'string' ||
    input.ownerSessionId === '' ||
    typeof input.workspaceId !== 'string' ||
    input.workspaceId === '' ||
    !isNonNegativeInteger(input.scopeRevision) ||
    !isNonNegativeInteger(input.generation)
  ) {
    return { ok: false, code: 'INVALID', reason: 'the reservation identity is malformed' }
  }
  const normalized = canonicalExecutionPaths(input.paths)
  if (!normalized.ok) return { ok: false, code: 'INVALID', reason: normalized.reason }
  const writingLimit = input.writingLimit ?? CONTINUOUS_EXECUTION_DEFAULTS.maxWriteLanes
  if (!isPositiveInteger(writingLimit)) {
    return { ok: false, code: 'INVALID', reason: 'the writing limit must be a positive integer' }
  }
  const clock = options.clock ?? Date.now
  return withRegistryLock(workspace, options, async (paths) => {
    const loaded = await inspectLocked(paths, options)
    if (loaded.status === 'recovery') {
      return {
        ok: false,
        code: 'RECOVERY_REQUIRED',
        reason: loaded.reason ?? 'the execution registry requires recovery',
        document: loaded.document,
      }
    }
    const doc = loaded.document
    const stop = loaded.stops[input.executionId]
    const execution = doc.state.executions[input.executionId]
    if (stop !== undefined || execution?.state === 'stopped' || execution?.state === 'stopping') {
      return {
        ok: false,
        code: 'STOPPED',
        reason: 'the execution is stopped and cannot admit work',
        document: doc,
      }
    }
    if (
      execution !== undefined &&
      (input.scopeRevision !== execution.scopeRevision || input.generation !== execution.generation)
    ) {
      return {
        ok: false,
        code: 'CONFLICT',
        reason:
          'the reservation scope revision or generation is stale for the registered execution',
        document: doc,
      }
    }
    const existing = doc.reservations.find(
      (entry) =>
        entry.executionId === input.executionId &&
        entry.laneId === input.laneId &&
        holdsOwnership(entry),
    )
    if (existing !== undefined) {
      if (
        (existing.state === 'reserved' || existing.state === 'active') &&
        sameReservationIdentity(existing, input, normalized.paths)
      ) {
        return { ok: true, reservation: existing, document: doc }
      }
      return {
        ok: false,
        code: 'CONFLICT',
        reason: `lane "${input.laneId}" is already reserved in state "${existing.state}"`,
        document: doc,
      }
    }
    let effectiveLimit = writingLimit
    if (execution !== undefined) {
      effectiveLimit = Math.min(effectiveLimit, execution.writingLimit, execution.maxWriteLanes)
    }
    if (input.mode === 'write') {
      if (writingCharges(doc.reservations) >= effectiveLimit) {
        return {
          ok: false,
          code: 'CAPACITY',
          reason: `repository writing capacity ${String(effectiveLimit)} is already occupied`,
          document: doc,
        }
      }
      for (const other of doc.reservations) {
        if (other.mode !== 'write' || !holdsOwnership(other)) continue
        if (other.executionId === input.executionId && other.laneId === input.laneId) continue
        const conflict = writeOwnershipConflict(
          {
            laneId: input.laneId,
            ...(input.worktree === undefined ? {} : { worktree: input.worktree }),
            ...(input.branch === undefined ? {} : { branch: input.branch }),
            paths: normalized.paths,
          },
          other,
        )
        if (conflict !== undefined) {
          return { ok: false, code: 'CONFLICT', reason: conflict, document: doc }
        }
      }
    }
    const now = clock()
    const reservation: ExecutionReservation = {
      id: `reservation-${randomUUID()}`,
      executionId: input.executionId,
      laneId: input.laneId,
      ownerSessionId: input.ownerSessionId,
      workspaceId: input.workspaceId,
      fingerprint: input.fingerprint,
      mode: input.mode,
      paths: normalized.paths,
      ...(input.worktree === undefined ? {} : { worktree: input.worktree }),
      ...(input.branch === undefined ? {} : { branch: input.branch }),
      ...(input.baseRevision === undefined ? {} : { baseRevision: input.baseRevision }),
      scopeRevision: input.scopeRevision,
      generation: input.generation,
      writingLimit: effectiveLimit,
      state: 'reserved',
      createdAt: now,
      updatedAt: now,
    }
    const nextState: ExecutionRegistryState = {
      ...doc.state,
      generation: doc.state.generation + 1,
      stopped: doc.state.stopped,
    }
    const committed = await commitLocked(
      paths,
      options,
      loaded,
      {
        state: nextState,
        reservations: [...doc.reservations, reservation],
        recovery: { required: false },
      },
      doc.state.stopped,
    )
    return { ok: true, reservation, document: committed }
  })
}

export interface TransitionExecutionReservationInput {
  readonly reservationId: string
  readonly state: 'reserved' | 'active' | 'parked' | 'relinquished'
  readonly expectedFingerprint?: string
}

/** Move one reservation between reserved, active, parked and relinquished. */
export async function transitionExecutionReservation(
  workspace: string,
  options: ExecutionRegistryOptions,
  input: TransitionExecutionReservationInput,
): Promise<ReservationResult<{ readonly reservation: ExecutionReservation }>> {
  const clock = options.clock ?? Date.now
  return withRegistryLock(workspace, options, async (paths) => {
    const loaded = await inspectLocked(paths, options)
    if (loaded.status === 'recovery') {
      return {
        ok: false,
        code: 'RECOVERY_REQUIRED',
        reason: loaded.reason ?? 'the execution registry requires recovery',
        document: loaded.document,
      }
    }
    const doc = loaded.document
    const reservation = doc.reservations.find((entry) => entry.id === input.reservationId)
    if (reservation === undefined) {
      return { ok: false, code: 'INVALID', reason: 'the reservation does not exist', document: doc }
    }
    if (
      input.expectedFingerprint !== undefined &&
      reservation.fingerprint !== input.expectedFingerprint
    ) {
      return {
        ok: false,
        code: 'CONFLICT',
        reason: 'the reservation fingerprint does not match',
        document: doc,
      }
    }
    const execution = doc.state.executions[reservation.executionId]
    if (
      (input.state === 'reserved' || input.state === 'active') &&
      execution !== undefined &&
      (reservation.scopeRevision !== execution.scopeRevision ||
        reservation.generation !== execution.generation)
    ) {
      return {
        ok: false,
        code: 'CONFLICT',
        reason:
          'the reservation scope revision or generation is stale for the registered execution',
        document: doc,
      }
    }
    if (reservation.state === input.state) {
      return { ok: true, reservation, document: doc }
    }
    if (
      (reservation.state === 'relinquished' || reservation.state === 'transferred') &&
      input.state !== 'relinquished'
    ) {
      return {
        ok: false,
        code: 'CONFLICT',
        reason: 'a released reservation cannot be revived',
        document: doc,
      }
    }
    const stopped = loaded.stops[reservation.executionId] !== undefined
    if (stopped && (input.state === 'reserved' || input.state === 'active')) {
      return {
        ok: false,
        code: 'STOPPED',
        reason: 'the execution is stopped and cannot admit work',
        document: doc,
      }
    }
    const chargesBefore =
      reservation.mode === 'write' &&
      (reservation.state === 'reserved' || reservation.state === 'active')
    const chargesAfter =
      reservation.mode === 'write' && (input.state === 'reserved' || input.state === 'active')
    if (
      !chargesBefore &&
      chargesAfter &&
      writingCharges(doc.reservations) >= reservation.writingLimit
    ) {
      return {
        ok: false,
        code: 'CAPACITY',
        reason: `repository writing capacity ${String(reservation.writingLimit)} is already occupied`,
        document: doc,
      }
    }
    const nextReservation: ExecutionReservation = {
      ...reservation,
      state: input.state,
      updatedAt: clock(),
    }
    const nextState: ExecutionRegistryState = {
      ...doc.state,
      generation: doc.state.generation + 1,
      stopped: doc.state.stopped,
    }
    const committed = await commitLocked(
      paths,
      options,
      loaded,
      {
        state: nextState,
        reservations: doc.reservations.map((entry) =>
          entry.id === nextReservation.id ? nextReservation : entry,
        ),
        recovery: { required: false },
      },
      doc.state.stopped,
    )
    return { ok: true, reservation: nextReservation, document: committed }
  })
}

export interface SplitReservationChild {
  readonly child: ExecutionChild
  readonly laneId?: string
  readonly fingerprint?: string
  readonly worktree?: string
  readonly branch?: string
  readonly baseRevision?: string
}

export interface SplitExecutionReservationInput {
  readonly reservationId: string
  readonly expectedFingerprint?: string
  /** Required when the broad reservation is active: runtime release was verified first. */
  readonly relinquishmentVerified?: boolean
  /** Required deliverables from the confirmed handoff plan, when the parent lane carries no descriptor. */
  readonly requiredDeliverables?: readonly string[]
  readonly children: readonly SplitReservationChild[]
}

/** Atomically replace one broad reservation with disjoint child reservations. */
export async function splitExecutionReservation(
  workspace: string,
  options: ExecutionRegistryOptions,
  input: SplitExecutionReservationInput,
): Promise<
  ReservationResult<{
    readonly parent: ExecutionReservation
    readonly children: readonly ExecutionReservation[]
  }>
> {
  const clock = options.clock ?? Date.now
  return withRegistryLock(workspace, options, async (paths) => {
    const loaded = await inspectLocked(paths, options)
    if (loaded.status === 'recovery') {
      return {
        ok: false,
        code: 'RECOVERY_REQUIRED',
        reason: loaded.reason ?? 'the execution registry requires recovery',
        document: loaded.document,
      }
    }
    const doc = loaded.document
    const parent = doc.reservations.find((entry) => entry.id === input.reservationId)
    if (parent === undefined || !holdsOwnership(parent)) {
      return {
        ok: false,
        code: 'INVALID',
        reason: 'the broad reservation is missing or already superseded',
        document: doc,
      }
    }
    if (
      input.expectedFingerprint !== undefined &&
      parent.fingerprint !== input.expectedFingerprint
    ) {
      return {
        ok: false,
        code: 'CONFLICT',
        reason: 'the broad reservation fingerprint does not match',
        document: doc,
      }
    }
    if (loaded.stops[parent.executionId] !== undefined) {
      return {
        ok: false,
        code: 'STOPPED',
        reason: 'the execution is stopped and cannot transfer ownership',
        document: doc,
      }
    }
    if (parent.state === 'active' && input.relinquishmentVerified !== true) {
      return {
        ok: false,
        code: 'RELINQUISHMENT_REQUIRED',
        reason: 'an active writer must be verified as relinquished before its scope is narrowed',
        document: doc,
      }
    }
    if (input.children.length === 0) {
      return {
        ok: false,
        code: 'INVALID',
        reason: 'a split must create at least one child reservation',
        document: doc,
      }
    }
    const parentPaths = canonicalExecutionPaths(parent.paths)
    if (!parentPaths.ok) {
      return { ok: false, code: 'INVALID', reason: parentPaths.reason, document: doc }
    }
    const parentExecution = doc.state.executions[parent.executionId]
    if (
      parentExecution !== undefined &&
      (parent.scopeRevision !== parentExecution.scopeRevision ||
        parent.generation !== parentExecution.generation)
    ) {
      return {
        ok: false,
        code: 'CONFLICT',
        reason: 'the broad reservation scope revision or generation is stale',
        document: doc,
      }
    }
    const parentLane =
      parentExecution?.lanes.find((lane) => lane.id === parent.laneId) ??
      doc.state.lanes[parent.laneId] ??
      Object.values(doc.state.lanes).find(
        (lane) => lane.executionId === parent.executionId && lane.id === parent.laneId,
      )
    const parentDescriptor = parentLane?.child ?? parent.child
    const parentPlanKey =
      parentLane?.kind === 'plan'
        ? parentLane.id
        : (parentDescriptor?.parentPlanKey ?? parent.laneId)
    const parentTasks: readonly string[] | undefined =
      parentLane !== undefined
        ? parentLane.taskCoverage
        : (parentDescriptor?.taskIds ?? parent.child?.taskIds)
    if (parentTasks === undefined) {
      return {
        ok: false,
        code: 'INVALID',
        reason: 'the parent lane task scope cannot be verified for transfer',
        document: doc,
      }
    }
    const parentTaskSet = new Set(parentTasks)
    let requiredDeliverables: readonly string[] | undefined
    const descriptorDeliverables = parentDescriptor?.deliverableSubsets
    if (descriptorDeliverables !== undefined && descriptorDeliverables.length > 0) {
      requiredDeliverables = descriptorDeliverables
    }
    if (input.requiredDeliverables !== undefined) {
      const requestedDeliverables = input.requiredDeliverables
      if (
        !hasStringArray(requestedDeliverables) ||
        requestedDeliverables.some((item) => item === '') ||
        new Set(requestedDeliverables).size !== requestedDeliverables.length
      ) {
        return {
          ok: false,
          code: 'INVALID',
          reason: 'the required deliverables plan is malformed',
          document: doc,
        }
      }
      const plannedDeliverables = [...(requiredDeliverables ?? [])].sort()
      const requestedSorted = [...requestedDeliverables].sort()
      if (
        requiredDeliverables !== undefined &&
        (plannedDeliverables.length !== requestedSorted.length ||
          !plannedDeliverables.every((item, index) => item === requestedSorted[index]))
      ) {
        return {
          ok: false,
          code: 'INVALID',
          reason: 'the required deliverables do not match the parent handoff plan',
          document: doc,
        }
      }
      requiredDeliverables = requestedDeliverables
    }
    const requiredDeliverableSet =
      requiredDeliverables === undefined ? undefined : new Set(requiredDeliverables)
    const planned: Array<{
      readonly laneId: string
      readonly fingerprint: string
      readonly paths: readonly string[]
      readonly child: ExecutionChild
      readonly worktree?: string
      readonly branch?: string
      readonly baseRevision?: string
    }> = []
    const laneIds = new Set<string>()
    for (const entry of input.children) {
      const child = entry.child
      if (
        typeof child !== 'object' ||
        child === null ||
        typeof child.childId !== 'string' ||
        child.childId === '' ||
        (child.mode !== 'read' && child.mode !== 'write') ||
        !Array.isArray(child.paths) ||
        !hasStringArray(child.taskIds) ||
        !hasStringArray(child.deliverableSubsets) ||
        typeof child.parentPlanKey !== 'string' ||
        child.parentPlanKey === '' ||
        typeof child.parentHeadingFingerprint !== 'string' ||
        child.parentHeadingFingerprint === '' ||
        !isNonNegativeInteger(child.partitionRevision) ||
        typeof child.fingerprint !== 'string'
      ) {
        return {
          ok: false,
          code: 'INVALID',
          reason: 'a child descriptor is malformed',
          document: doc,
        }
      }
      const laneId = entry.laneId ?? child.childId
      const fingerprint = entry.fingerprint ?? child.fingerprint
      if (
        entry.fingerprint !== undefined &&
        child.fingerprint !== '' &&
        entry.fingerprint !== child.fingerprint
      ) {
        return {
          ok: false,
          code: 'INVALID',
          reason: 'the child fingerprint does not match its execution child descriptor',
          document: doc,
        }
      }
      if (!LANE_ID.test(laneId) || laneId === parent.laneId) {
        return {
          ok: false,
          code: 'INVALID',
          reason: `child lane id "${laneId}" is invalid or collides with its parent`,
          document: doc,
        }
      }
      if (laneIds.has(laneId)) {
        return {
          ok: false,
          code: 'CONFLICT',
          reason: `child lane id "${laneId}" is duplicated`,
          document: doc,
        }
      }
      if (
        doc.reservations.some(
          (existing) =>
            existing.id !== parent.id && existing.laneId === laneId && holdsOwnership(existing),
        )
      ) {
        return {
          ok: false,
          code: 'CONFLICT',
          reason: `child lane id "${laneId}" is already reserved`,
          document: doc,
        }
      }
      if (!LANE_ID.test(child.childId) || typeof fingerprint !== 'string' || fingerprint === '') {
        return {
          ok: false,
          code: 'INVALID',
          reason: 'a child identity is malformed',
          document: doc,
        }
      }
      const normalized = canonicalExecutionPaths(child.paths)
      if (!normalized.ok) {
        return { ok: false, code: 'INVALID', reason: normalized.reason, document: doc }
      }
      if (
        child.taskIds.some((task) => task === '') ||
        child.deliverableSubsets.some((deliverable) => deliverable === '') ||
        new Set(child.taskIds).size !== child.taskIds.length ||
        new Set(child.deliverableSubsets).size !== child.deliverableSubsets.length
      ) {
        return {
          ok: false,
          code: 'INVALID',
          reason: `child "${child.childId}" has malformed task or deliverable coverage`,
          document: doc,
        }
      }
      if (child.parentPlanKey !== parentPlanKey) {
        return {
          ok: false,
          code: 'INVALID',
          reason: `child "${child.childId}" does not belong to parent plan "${parentPlanKey}"`,
          document: doc,
        }
      }
      if (child.taskIds.length === 0 && child.deliverableSubsets.length === 0) {
        return {
          ok: false,
          code: 'INVALID',
          reason: `child "${child.childId}" covers no task or deliverable subset`,
          document: doc,
        }
      }
      for (const taskId of child.taskIds) {
        if (!parentTaskSet.has(taskId)) {
          return {
            ok: false,
            code: 'INVALID',
            reason: `child task "${taskId}" is outside the parent task scope`,
            document: doc,
          }
        }
      }
      if (requiredDeliverableSet !== undefined) {
        for (const deliverable of child.deliverableSubsets) {
          if (!requiredDeliverableSet.has(deliverable)) {
            return {
              ok: false,
              code: 'INVALID',
              reason: `child deliverable "${deliverable}" is outside the required parent outcomes`,
              document: doc,
            }
          }
        }
      }
      if (parent.mode === 'read' && child.mode === 'write') {
        return {
          ok: false,
          code: 'INVALID',
          reason: 'a read-only broad scope cannot create writing children',
          document: doc,
        }
      }
      for (const path of normalized.paths) {
        if (
          !parentPaths.paths.some((broad) => {
            const a = executionPathKey(path)
            const b = executionPathKey(broad)
            return a === b || a.startsWith(`${b}/`)
          })
        ) {
          return {
            ok: false,
            code: 'INVALID',
            reason: `child path "${path}" expands beyond the broad reservation`,
            document: doc,
          }
        }
      }
      for (const prior of planned) {
        for (const path of normalized.paths) {
          for (const owned of prior.paths) {
            if (executionPathsOverlap(path, owned)) {
              return {
                ok: false,
                code: 'CONFLICT',
                reason: `child path "${path}" overlaps sibling path "${owned}"`,
                document: doc,
              }
            }
          }
        }
        for (const deliverable of child.deliverableSubsets) {
          if (prior.child.deliverableSubsets.includes(deliverable)) {
            return {
              ok: false,
              code: 'INVALID',
              reason: `deliverable "${deliverable}" is assigned to both "${prior.laneId}" and "${laneId}"`,
              document: doc,
            }
          }
        }
        if (child.mode === 'write' && prior.child.mode === 'write') {
          if (
            entry.worktree !== undefined &&
            prior.worktree !== undefined &&
            foldPath(entry.worktree) === foldPath(prior.worktree)
          ) {
            return {
              ok: false,
              code: 'CONFLICT',
              reason: `child worktree root conflicts with sibling lane "${prior.laneId}"`,
              document: doc,
            }
          }
          if (
            entry.branch !== undefined &&
            prior.branch !== undefined &&
            entry.branch === prior.branch
          ) {
            return {
              ok: false,
              code: 'CONFLICT',
              reason: `child branch conflicts with sibling lane "${prior.laneId}"`,
              document: doc,
            }
          }
        }
      }
      if (child.mode === 'write') {
        for (const other of doc.reservations) {
          if (other.id === parent.id || other.mode !== 'write' || !holdsOwnership(other)) {
            continue
          }
          const conflict = writeOwnershipConflict(
            {
              laneId,
              ...(entry.worktree === undefined ? {} : { worktree: entry.worktree }),
              ...(entry.branch === undefined ? {} : { branch: entry.branch }),
              paths: normalized.paths,
            },
            other,
          )
          if (conflict !== undefined) {
            return { ok: false, code: 'CONFLICT', reason: conflict, document: doc }
          }
        }
      }
      laneIds.add(laneId)
      planned.push({
        laneId,
        fingerprint,
        paths: normalized.paths,
        child,
        ...(entry.worktree === undefined ? {} : { worktree: entry.worktree }),
        ...(entry.branch === undefined ? {} : { branch: entry.branch }),
        ...(entry.baseRevision === undefined ? {} : { baseRevision: entry.baseRevision }),
      })
    }
    for (const broad of parentPaths.paths) {
      const covered = planned.some((child) =>
        child.paths.some((path) => {
          const a = executionPathKey(path)
          const b = executionPathKey(broad)
          return a === b || a.startsWith(`${b}/`)
        }),
      )
      if (!covered) {
        return {
          ok: false,
          code: 'INVALID',
          reason: `broad path "${broad}" is not covered by any child reservation`,
          document: doc,
        }
      }
    }
    const coveredTasks = new Set(planned.flatMap((entry) => entry.child.taskIds))
    for (const taskId of parentTasks) {
      if (!coveredTasks.has(taskId)) {
        return {
          ok: false,
          code: 'INVALID',
          reason: `parent task "${taskId}" is not covered by any child reservation`,
          document: doc,
        }
      }
      const covering = planned.filter((entry) => entry.child.taskIds.includes(taskId))
      if (covering.length > 1) {
        const validSplit = covering.every((entry, index) => {
          if (entry.child.deliverableSubsets.length === 0) return false
          return covering.every(
            (other, otherIndex) =>
              otherIndex === index ||
              entry.child.deliverableSubsets.every(
                (deliverable) => !other.child.deliverableSubsets.includes(deliverable),
              ),
          )
        })
        if (!validSplit) {
          return {
            ok: false,
            code: 'INVALID',
            reason: `parent task "${taskId}" is covered by several children without disjoint deliverable subsets`,
            document: doc,
          }
        }
      }
    }
    if (requiredDeliverables !== undefined) {
      const coveredDeliverables = new Set(
        planned.flatMap((entry) => entry.child.deliverableSubsets),
      )
      for (const deliverable of requiredDeliverables) {
        if (!coveredDeliverables.has(deliverable)) {
          return {
            ok: false,
            code: 'INVALID',
            reason: `required deliverable "${deliverable}" is not covered by any child reservation`,
            document: doc,
          }
        }
      }
    }
    const existingCharges = doc.reservations.filter(
      (entry) =>
        entry.id !== parent.id &&
        entry.mode === 'write' &&
        (entry.state === 'reserved' || entry.state === 'active'),
    ).length
    const childCharges = planned.filter((entry) => entry.child.mode === 'write').length
    if (existingCharges + childCharges > parent.writingLimit) {
      return {
        ok: false,
        code: 'CAPACITY',
        reason: `splitting would exceed repository writing capacity ${String(parent.writingLimit)}`,
        document: doc,
      }
    }
    const now = clock()
    const children: ExecutionReservation[] = planned.map((entry) => ({
      id: `reservation-${randomUUID()}`,
      executionId: parent.executionId,
      laneId: entry.laneId,
      ownerSessionId: parent.ownerSessionId,
      workspaceId: parent.workspaceId,
      fingerprint: entry.fingerprint,
      mode: entry.child.mode,
      paths: entry.paths,
      ...(entry.worktree === undefined ? {} : { worktree: entry.worktree }),
      ...(entry.branch === undefined ? {} : { branch: entry.branch }),
      ...(entry.baseRevision === undefined ? {} : { baseRevision: entry.baseRevision }),
      scopeRevision: parent.scopeRevision,
      generation: parent.generation,
      writingLimit: parent.writingLimit,
      state: 'reserved',
      parentReservationId: parent.id,
      child: entry.child,
      createdAt: now,
      updatedAt: now,
    }))
    const nextParent: ExecutionReservation = {
      ...parent,
      state: 'transferred',
      childReservationIds: children.map((entry) => entry.id),
      updatedAt: now,
    }
    let nextState: ExecutionRegistryState = {
      ...doc.state,
      generation: doc.state.generation + 1,
      stopped: doc.state.stopped,
    }
    if (parentLane !== undefined) {
      const childLanes: ExecutionLane[] = planned.map((entry, index) => {
        const reservation = children[index]
        if (reservation === undefined) {
          throw new ExecutionRegistryError('a committed child reservation is missing')
        }
        return {
          id: entry.laneId,
          executionId: parent.executionId,
          unitId: parentLane.unitId,
          kind: 'child',
          state: 'reserved',
          ...(parentLane.owner === undefined ? {} : { owner: parentLane.owner }),
          taskCoverage: [...entry.child.taskIds],
          paths: entry.paths,
          mode: entry.child.mode,
          dependencies: [],
          fingerprint: entry.fingerprint,
          ...(entry.worktree === undefined ? {} : { worktree: entry.worktree }),
          ...(entry.branch === undefined ? {} : { branch: entry.branch }),
          ...(entry.baseRevision === undefined ? {} : { baseRevision: entry.baseRevision }),
          child: entry.child,
        }
      })
      const lanes: Record<string, ExecutionLane> = { ...doc.state.lanes }
      for (const lane of childLanes) {
        if (lanes[lane.id] !== undefined) {
          return {
            ok: false,
            code: 'CONFLICT',
            reason: `child lane "${lane.id}" already exists in the execution registry`,
            document: doc,
          }
        }
        lanes[lane.id] = lane
      }
      const execution = doc.state.executions[parent.executionId]
      if (execution === undefined) {
        nextState = { ...nextState, lanes }
      } else {
        const childIds = new Set(childLanes.map((lane) => lane.id))
        const nextExecution: ExecutionSummary = {
          ...execution,
          lanes: [...execution.lanes.filter((lane) => !childIds.has(lane.id)), ...childLanes],
        }
        nextState = {
          ...nextState,
          lanes,
          executions: { ...doc.state.executions, [parent.executionId]: nextExecution },
        }
      }
    }
    const nextReservations = [
      ...doc.reservations.map((entry) => (entry.id === nextParent.id ? nextParent : entry)),
      ...children,
    ]
    const committed = await commitLocked(
      paths,
      options,
      loaded,
      { state: nextState, reservations: nextReservations, recovery: { required: false } },
      doc.state.stopped,
    )
    return { ok: true, parent: nextParent, children, document: committed }
  })
}

export interface StopExecutionInput {
  readonly executionId: string
  readonly at?: number
}

export interface StopExecutionResult {
  readonly ok: boolean
  readonly stop?: DurableExecutionStop
  readonly repeated?: boolean
  readonly document: ExecutionRegistryDocument
  readonly code?: 'INVALID' | 'RECOVERY_REQUIRED'
  readonly reason?: string
}

/** Persist an idempotent durable stop before any further admission is considered. */
export async function stopExecution(
  workspace: string,
  options: ExecutionRegistryOptions,
  input: StopExecutionInput,
): Promise<StopExecutionResult> {
  if (!IDENTIFIER.test(input.executionId)) {
    return {
      ok: false,
      code: 'INVALID',
      reason: 'the execution id is malformed',
      document: { state: emptyState(), reservations: [], recovery: { required: false } },
    }
  }
  const clock = options.clock ?? Date.now
  return withRegistryLock(workspace, options, async (paths) => {
    const loaded = await inspectLocked(paths, options)
    const existing = loaded.stops[input.executionId]
    if (existing !== undefined) {
      return { ok: true, stop: existing, repeated: true, document: loaded.document }
    }
    const execution = loaded.document.state.executions[input.executionId]
    const generation = Math.max(1, (execution?.cancellationGeneration ?? 0) + 1)
    const at = input.at ?? clock()
    if (!isFiniteNumber(at)) {
      return {
        ok: false,
        code: 'INVALID',
        reason: 'the stop time is invalid',
        document: loaded.document,
      }
    }
    const stop: DurableExecutionStop = { generation, at }
    if (loaded.status === 'recovery') {
      // A stop stays authoritative even while an unreadable state is quarantined:
      // persist it in the authenticated ledger without clearing recovery or
      // granting any admission.
      if (loaded.authFailure && !loaded.stopsVerified) {
        return {
          ok: false,
          code: 'RECOVERY_REQUIRED',
          reason:
            'the durable stop ledger failed authentication; the original records are preserved and admission stays blocked',
          document: loaded.document,
        }
      }
      const stopped = { ...loaded.stops, [input.executionId]: stop }
      const ledgerGeneration =
        Math.max(loaded.document.state.generation, loaded.ledger?.generation ?? 0) + 1
      if (loaded.ledgerIssue !== undefined) {
        const stamp = `${String(Date.now())}-${randomUUID().slice(0, 8)}`
        await renameWithRetry(paths.stops, `${paths.stops}.corrupt.${stamp}`).catch(() => undefined)
      }
      const ledger = makeStopsEnvelope(paths, options.auth, ledgerGeneration, stopped)
      await atomicWrite(paths.stops, serializeEnvelope(ledger))
      return {
        ok: true,
        stop,
        repeated: false,
        document: {
          ...loaded.document,
          state: { ...loaded.document.state, stopped },
        },
      }
    }
    const doc = loaded.document
    const stopped = { ...doc.state.stopped, [input.executionId]: stop }
    const executions =
      execution === undefined
        ? doc.state.executions
        : {
            ...doc.state.executions,
            [input.executionId]: {
              ...execution,
              state: 'stopped' as const,
              cancellationGeneration: generation,
              generation: Math.max(execution.generation, generation),
            },
          }
    const nextState: ExecutionRegistryState = {
      ...doc.state,
      generation: doc.state.generation + 1,
      executions,
      stopped,
    }
    const committed = await commitLocked(
      paths,
      options,
      loaded,
      { state: nextState, reservations: doc.reservations, recovery: { required: false } },
      stopped,
    )
    return { ok: true, stop, repeated: false, document: committed }
  })
}

/** Read a verified durable stop, including one recovered from the stop ledger. */
export async function isExecutionStopped(
  workspace: string,
  options: ExecutionRegistryOptions,
  executionId: string,
): Promise<DurableExecutionStop | undefined> {
  const result = await readExecutionRegistry(workspace, options)
  return result.stops[executionId]
}

/** Read the authenticated state under the shared lock without mutating it. */
export async function readExecutionRegistry(
  workspace: string,
  options: ExecutionRegistryOptions,
): Promise<ExecutionRegistryReadResult> {
  return withRegistryLock(workspace, options, async (paths) => {
    const loaded = await inspectLocked(paths, options)
    return {
      status: loaded.status,
      document: loaded.document,
      stops: loaded.stops,
      ...(loaded.reason === undefined ? {} : { reason: loaded.reason }),
    }
  })
}

function validateStoppedInvariants(
  proposed: ExecutionRegistryState,
  stops: Readonly<Record<string, DurableExecutionStop>>,
): void {
  for (const [executionId, stop] of Object.entries(stops)) {
    const execution = proposed.executions[executionId]
    if (execution === undefined) continue
    if (execution.cancellationGeneration < stop.generation) {
      throw new ExecutionRegistryError(
        `execution "${executionId}" lost its durable cancellation generation`,
      )
    }
    if (execution.state !== 'stopped' && execution.state !== 'stopping') {
      throw new ExecutionRegistryError(
        `execution "${executionId}" cannot leave its durable stopped state`,
      )
    }
  }
}

function applyDurableStops(
  state: ExecutionRegistryState,
  stops: Readonly<Record<string, DurableExecutionStop>>,
): ExecutionRegistryState {
  const executions = { ...state.executions }
  let changed = false
  for (const [executionId, stop] of Object.entries(stops)) {
    const execution = executions[executionId]
    if (execution === undefined) continue
    const cancellationGeneration = Math.max(execution.cancellationGeneration, stop.generation)
    const stoppedState = execution.state === 'stopping' ? 'stopping' : 'stopped'
    if (
      execution.cancellationGeneration === cancellationGeneration &&
      execution.state === stoppedState
    ) {
      continue
    }
    executions[executionId] = {
      ...execution,
      state: stoppedState,
      cancellationGeneration,
      generation: Math.max(execution.generation, stop.generation),
    }
    changed = true
  }
  return changed ? { ...state, executions } : state
}

function sameHeldReservationIdentity(
  left: ExecutionReservation,
  right: ExecutionReservation,
): boolean {
  return (
    holdsOwnership(left) &&
    left.id === right.id &&
    left.executionId === right.executionId &&
    left.laneId === right.laneId &&
    left.ownerSessionId === right.ownerSessionId &&
    left.workspaceId === right.workspaceId &&
    left.fingerprint === right.fingerprint &&
    left.mode === right.mode &&
    left.worktree === right.worktree &&
    left.branch === right.branch &&
    left.baseRevision === right.baseRevision &&
    left.scopeRevision === right.scopeRevision &&
    left.generation === right.generation &&
    JSON.stringify(left.paths) === JSON.stringify(right.paths) &&
    JSON.stringify(left.child ?? null) === JSON.stringify(right.child ?? null)
  )
}

export type ExecutionRegistryMutator = (
  document: ExecutionRegistryDocument,
  context: ExecutionRegistryMutationContext,
) => ExecutionRegistryDocument | Promise<ExecutionRegistryDocument>

/**
 * Authenticated read-modify-write transaction for scheduler and scope modules.
 * The callback's generation is normalized to the next monotonic generation;
 * durable stops are merged and can never be dropped.
 */
export async function transactExecutionRegistry(
  workspace: string,
  options: ExecutionRegistryOptions,
  mutate: ExecutionRegistryMutator,
): Promise<ExecutionRegistryDocument> {
  const clock = options.clock ?? Date.now
  return withRegistryLock(workspace, options, async (paths) => {
    const loaded = await inspectLocked(paths, options)
    if (loaded.status === 'recovery') {
      throw new ExecutionRegistryRecoveryError(
        loaded.reason ?? 'the execution registry requires recovery',
      )
    }
    const base = loaded.document
    const nextGeneration = base.state.generation + 1
    const proposedRaw = await mutate(base, { now: clock(), nextGeneration })
    const proposedState = structuredClone(proposedRaw.state)
    const reservations = validateReservations(structuredClone(proposedRaw.reservations))
    if (reservations === undefined || !isValidRegistryState(proposedState)) {
      throw new ExecutionRegistryError('the proposed execution registry document is malformed')
    }
    const merged = mergeStops([loaded.stops, proposedState.stopped])
    if (merged.conflict) {
      throw new ExecutionRegistryError('the proposed durable stops conflict with recorded stops')
    }
    const nextState: ExecutionRegistryState = {
      ...proposedState,
      generation: nextGeneration,
      stopped: merged.stopped,
    }
    validateStoppedInvariants(nextState, merged.stopped)
    const existingIds = new Set(base.reservations.map((entry) => entry.id))
    for (const reservation of reservations) {
      if (
        !existingIds.has(reservation.id) &&
        merged.stopped[reservation.executionId] !== undefined
      ) {
        throw new ExecutionRegistryError(
          `a stopped execution "${reservation.executionId}" cannot receive a new reservation`,
        )
      }
    }
    return commitLocked(
      paths,
      options,
      loaded,
      { state: nextState, reservations, recovery: { required: false } },
      merged.stopped,
    )
  })
}

export interface RecoverExecutionRegistryInput {
  /** Registry generation of the verified snapshot being replaced; required with a snapshot. */
  readonly expectedGeneration?: number
  readonly state?: ExecutionRegistryState
  readonly reservations?: readonly ExecutionReservation[]
}

/**
 * Complete recovery after the caller reconciled runtime ownership. Invalid
 * files are quarantined, never deleted, and authenticated durable stops stay
 * in force. New admissions remain blocked until this explicit boundary.
 */
export async function recoverExecutionRegistry(
  workspace: string,
  options: ExecutionRegistryOptions,
  input: RecoverExecutionRegistryInput = {},
): Promise<ExecutionRegistryDocument> {
  return withRegistryLock(workspace, options, async (paths) => {
    const loaded = await inspectLocked(paths, options)
    const replacing = input.state !== undefined || input.reservations !== undefined
    if (loaded.status === 'ok' && !replacing) return loaded.document
    if (loaded.status === 'missing' && !replacing) return loaded.document
    if (loaded.status === 'recovery') {
      if (!loaded.stopsVerified) {
        throw new ExecutionRegistryRecoveryError(
          'the durable stop ledger is not authenticated; original records are preserved and admission stays blocked',
        )
      }
      if (loaded.authFailure && !loaded.stateVerified) {
        throw new ExecutionRegistryRecoveryError(
          'the execution state failed authentication; original records are preserved and admission stays blocked',
        )
      }
      if (!replacing && !loaded.stateVerified) {
        throw new ExecutionRegistryRecoveryError(
          'no verified execution state exists for automatic recovery; original records are preserved',
        )
      }
    }
    if (replacing) {
      if (
        input.expectedGeneration === undefined ||
        !isNonNegativeInteger(input.expectedGeneration)
      ) {
        throw new ExecutionRegistryError(
          'recovery with a replacement snapshot requires the verified expectedGeneration',
        )
      }
      if (input.expectedGeneration !== loaded.document.state.generation) {
        throw new ExecutionRegistryError(
          `the recovery snapshot generation ${String(input.expectedGeneration)} is stale for the current generation ${String(loaded.document.state.generation)}`,
        )
      }
    }
    if (loaded.status === 'ok') {
      const candidateState = structuredClone(input.state ?? loaded.document.state)
      const candidateReservations =
        input.reservations === undefined
          ? loaded.document.reservations
          : validateReservations(structuredClone(input.reservations))
      if (
        candidateReservations !== undefined &&
        isValidRegistryState(candidateState) &&
        JSON.stringify(candidateState) === JSON.stringify(loaded.document.state) &&
        JSON.stringify(candidateReservations) === JSON.stringify(loaded.document.reservations)
      ) {
        return loaded.document
      }
      throw new ExecutionRegistryError(
        'the execution registry is already current; recovery cannot replace verified owners',
      )
    }
    const sourceState = structuredClone(input.state ?? loaded.document.state)
    const sourceReservations =
      input.reservations === undefined
        ? loaded.document.reservations
        : validateReservations(structuredClone(input.reservations))
    if (sourceReservations === undefined || !isValidRegistryState(sourceState)) {
      throw new ExecutionRegistryError('the recovery replacement document is malformed')
    }
    if (replacing) {
      for (const held of loaded.document.reservations) {
        if (!holdsOwnership(held)) continue
        const kept = sourceReservations.find((entry) => entry.id === held.id)
        if (kept === undefined || !sameHeldReservationIdentity(kept, held)) {
          throw new ExecutionRegistryError(
            `the recovery snapshot drops or changes currently held reservation "${held.id}"`,
          )
        }
      }
    }
    const merged = mergeStops([loaded.stops, sourceState.stopped])
    const nextGeneration =
      Math.max(
        loaded.document.state.generation,
        sourceState.generation,
        loaded.ledger?.generation ?? 0,
      ) + 1
    const state: ExecutionRegistryState = applyDurableStops(
      {
        ...sourceState,
        version: 1,
        generation: nextGeneration,
        stopped: merged.stopped,
      },
      merged.stopped,
    )
    validateStoppedInvariants(state, merged.stopped)
    const stamp = `${String(Date.now())}-${randomUUID().slice(0, 8)}`
    if (loaded.primaryIssue !== undefined && loaded.primaryIssue !== 'the state file is missing') {
      await renameWithRetry(paths.state, `${paths.state}.corrupt.${stamp}`).catch(() => undefined)
    }
    if (loaded.ledgerIssue !== undefined) {
      await renameWithRetry(paths.stops, `${paths.stops}.corrupt.${stamp}`).catch(() => undefined)
    }
    if (loaded.backupIssue !== undefined) {
      await renameWithRetry(paths.backup, `${paths.backup}.corrupt.${stamp}`).catch(() => undefined)
    }
    const envelope = makeStateEnvelope(paths, options.auth, state, sourceReservations, {
      required: false,
      reason: '',
      detectedAt: 0,
    })
    const ledger = makeStopsEnvelope(paths, options.auth, nextGeneration, merged.stopped)
    await atomicWrite(paths.stops, serializeEnvelope(ledger))
    await atomicWrite(paths.backup, serializeEnvelope(envelope))
    await atomicWrite(paths.state, serializeEnvelope(envelope))
    return {
      state,
      reservations: sourceReservations,
      recovery: { required: false },
    }
  })
}
