import type { HostAuth } from './host-auth.js'
import {
  type ProtectedAuthorizationResult,
  type ProtectedBinding,
  type ProtectedExecutionResult,
  ProtectedExecutor,
  type ProtectedRevocation,
} from './protected-execution.js'
import type {
  DecisionBoundaries,
  GateRequest,
  PreparedDecision,
  ProtectedOperation,
  RuntimeLease,
} from './runtime/contracts.js'
import { LeaseBusyError, LeaseFenceError, type LeaseManager } from './runtime/leases.js'
import {
  type ProducerFrontier,
  type RequiredProducerFrontier,
  validateProducerFrontiers,
} from './runtime/projection-exchange.js'
import type { ProjectionStore, WorkspaceProjectionSnapshot } from './runtime/projections.js'

/** Domain for host-signed fresh store evidence checked immediately before a protected commit. */
export const PROTECTED_STORE_DOMAIN = 'workflows/protected-execution/store/v1'

/** Exact handler refusal when this host cannot safely defer a protected action. */
export const PREPARED_RETRY_REASON = 'workflows state is being prepared; retry the call'
export const PREPARED_RETRY_FALLBACK = Object.freeze({
  ok: false,
  status: 'PENDING',
  code: 'defer-unavailable',
  retryable: true,
  reason: PREPARED_RETRY_REASON,
  fallback: 'prepared-retry',
} satisfies PreparedRetryFallback)

const MAX_TEXT = 1024
const MAX_REASON = 300
const MAX_FRONTIERS = 1024
const MAX_REFS = 256
const SHA_PATTERN = /^[a-f0-9]{7,64}$/u
const PROTECTED_OPERATIONS: ReadonlySet<string> = new Set<ProtectedOperation>([
  'archive',
  'managed-merge',
  'goal-completion',
  'workflows-start',
  'workflows-resume',
  'workflows-cancel',
  'workflows-update',
  'workflows-note',
  'workflows-evidence',
  'workflows-adopt',
  'workflows-execution',
])

export type ProtectedHostRefusalCode =
  | 'invalid-request'
  | 'defer-unavailable'
  | 'definitions-pending'
  | 'definitions-failed'
  | 'unresolved-authority'
  | 'decision-unavailable'
  | 'decision-pending'
  | 'decision-denied'
  | 'decision-expired'
  | 'decision-stale'
  | 'revision-changed'
  | 'frontier-changed'
  | 'lease-invalid'
  | 'lease-busy'
  | 'lease-fenced'
  | 'lease-expired'
  | 'authorization-invalid'
  | 'authorization-expired'
  | 'authorization-revoked'
  | 'binding-changed'
  | 'head-changed'
  | 'input-changed'
  | 'store-unreadable'
  | 'integrity-failed'
  | 'worker-degraded'
  | 'frontier-unconfirmed'
  | 'ref-unauthorized'
  | 'stale-sha'
  | 'ref-transition-failed'
  | 'operation-failed'
  | 'revalidation-failed'
  | 'disposed'

export interface ProtectedHostRefusal {
  readonly ok: false
  readonly status: 'PENDING' | 'DENY'
  readonly code: ProtectedHostRefusalCode
  readonly retryable: boolean
  readonly reason: string
  readonly fallback?: 'prepared-retry'
}

export interface PreparedRetryFallback extends ProtectedHostRefusal {
  readonly status: 'PENDING'
  readonly code: 'defer-unavailable'
  readonly retryable: true
  readonly reason: typeof PREPARED_RETRY_REASON
  readonly fallback: 'prepared-retry'
}

/** Fresh authoritative store state, signed with HostAuth and re-read under the lease fence. */
export interface ProtectedStoreBody {
  readonly workspace: string
  readonly storeRevision: string
  readonly changeRevision: string
  readonly evidenceRevision: string
  readonly ownerFrontier: number
  readonly evaluatedThrough: number
  readonly head: string
  readonly inputDigest: string
  readonly frontiers: readonly ProducerFrontier[]
  readonly refs?: Readonly<Record<string, string>>
}

export interface SignedProtectedStore {
  readonly body: ProtectedStoreBody
  readonly signature: string
}

export type ProtectedStoreReader = () =>
  | SignedProtectedStore
  | undefined
  | Promise<SignedProtectedStore | undefined>

/** Sign one fresh store snapshot with the host key; callers pass only the verified body. */
export function signProtectedStore(body: ProtectedStoreBody, auth: HostAuth): SignedProtectedStore {
  return { body, signature: auth.sign(PROTECTED_STORE_DOMAIN, body) }
}

export interface ProtectedAuthority {
  readonly scopeId: string
  readonly boundaries: DecisionBoundaries
  readonly requiredFrontiers?: readonly RequiredProducerFrontier[]
  /** Exact branch refs this prepared operation is allowed to transition. */
  readonly approvedRefs?: readonly string[]
}

export interface ProtectedPrepareInput {
  readonly binding: ProtectedBinding
  readonly lease: RuntimeLease
  readonly authority: ProtectedAuthority
  readonly refUpdates?: readonly ProtectedRefUpdate[]
  readonly expiresAt?: number
  readonly canDefer?: boolean
}

export type ProtectedPrepareResult =
  | {
      readonly ok: true
      readonly status: 'queued'
      readonly authorizationId: string
      readonly expiresAt: number
    }
  | ProtectedHostRefusal

export interface ProtectedRefUpdate {
  readonly ref: string
  readonly expectedOldSha: string
  readonly newSha: string
}

export type ProtectedRefTransitionOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly reason: 'stale-sha' | 'unavailable' | 'denied'
      readonly message?: string
    }

/** Injected atomic transition; the adapter itself never runs Git commands. */
export type ProtectedRefTransition = (
  updates: readonly ProtectedRefUpdate[],
  binding: ProtectedBinding,
) => ProtectedRefTransitionOutcome | Promise<ProtectedRefTransitionOutcome>

export interface ProtectedExecuteInput<T> {
  readonly authorizationId: string
  readonly binding: ProtectedBinding
  readonly lease: RuntimeLease
  readonly refUpdates?: readonly ProtectedRefUpdate[]
  readonly refTransition?: ProtectedRefTransition
  readonly operation: (binding: ProtectedBinding) => T | Promise<T>
}

export type ProtectedHostExecutionResult<T> =
  | { readonly ok: true; readonly value: T }
  | ProtectedHostRefusal

export type ProtectedWorkerHealth = 'ready' | 'degraded'

export interface ProtectedExecutionHostOptions {
  readonly projections: ProjectionStore
  readonly leases: LeaseManager
  readonly auth: HostAuth
  readonly readStore: ProtectedStoreReader
  readonly executor?: ProtectedExecutor
  readonly now?: () => number
  readonly idFactory?: () => string
  readonly ttlMs?: number
  readonly workerHealth?: () => ProtectedWorkerHealth
  /** Host capability probe: false means the protected action must be refused for prepared retry. */
  readonly canDefer?: (operation: ProtectedOperation) => boolean
}

interface PreparedContext {
  readonly binding: ProtectedBinding
  readonly authority: ProtectedAuthority
  readonly refUpdates: readonly ProtectedRefUpdate[]
  readonly leaseOwner: string
  readonly leaseEpoch: number
  readonly authorizationExpiresAt: number
}

interface ActiveAuthorization {
  readonly binding: ProtectedBinding
  revokedReason: string | undefined
}

interface VerifiedCommit {
  readonly decision: PreparedDecision
  readonly lease: RuntimeLease
}

type AuthorityCheck =
  | {
      readonly ok: true
      readonly projection: WorkspaceProjectionSnapshot
      readonly decision: PreparedDecision
    }
  | ProtectedHostRefusal

type StoreVerification =
  | { readonly ok: true; readonly body: ProtectedStoreBody }
  | { readonly ok: false; readonly refusal: ProtectedHostRefusal }

class ProtectedCommitAbort extends Error {
  readonly refusal: ProtectedHostRefusal

  constructor(refusal: ProtectedHostRefusal) {
    super(refusal.reason)
    this.name = 'ProtectedCommitAbort'
    this.refusal = refusal
  }
}

function bounded(value: string): string {
  return value.length <= MAX_REASON ? value : value.slice(0, MAX_REASON)
}

function errorText(error: unknown): string {
  return bounded(error instanceof Error ? error.message : String(error))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyText(value: unknown, maximum = MAX_TEXT): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum
}

function optionalText(value: unknown, maximum = MAX_TEXT): value is string {
  return typeof value === 'string' && value.length <= maximum
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function refusal(
  status: 'PENDING' | 'DENY',
  code: ProtectedHostRefusalCode,
  retryable: boolean,
  reason: string,
): ProtectedHostRefusal {
  return Object.freeze({ ok: false, status, code, retryable, reason: bounded(reason) })
}

function pending(code: ProtectedHostRefusalCode, reason: string): ProtectedHostRefusal {
  return refusal('PENDING', code, true, reason)
}

function deny(code: ProtectedHostRefusalCode, reason: string): ProtectedHostRefusal {
  return refusal('DENY', code, false, reason)
}

function copyBinding(binding: ProtectedBinding): ProtectedBinding {
  return Object.freeze({
    workspace: binding.workspace,
    session: binding.session,
    turn: binding.turn,
    generation: binding.generation,
    callId: binding.callId,
    owner: binding.owner,
    head: binding.head,
    inputDigest: binding.inputDigest,
    operation: binding.operation,
    operationFingerprint: binding.operationFingerprint,
  })
}

function matchesRevocation(
  binding: ProtectedBinding,
  match: ProtectedRevocation | undefined,
): boolean {
  if (match === undefined) return true
  if (!isRecord(match)) return true
  for (const field of [
    'workspace',
    'session',
    'turn',
    'callId',
    'owner',
    'head',
    'inputDigest',
    'operation',
    'operationFingerprint',
  ] as const) {
    const expected = match[field]
    if (expected !== undefined && binding[field] !== expected) return false
  }
  if (match.generation !== undefined && binding.generation !== match.generation) return false
  return true
}

function validBinding(value: unknown): value is ProtectedBinding {
  if (!isRecord(value)) return false
  for (const field of [
    'workspace',
    'session',
    'turn',
    'callId',
    'owner',
    'head',
    'inputDigest',
    'operation',
    'operationFingerprint',
  ] as const) {
    if (!nonEmptyText(value[field])) return false
  }
  return nonNegativeInteger(value.generation) && PROTECTED_OPERATIONS.has(String(value.operation))
}

function validLease(value: unknown): value is RuntimeLease {
  if (!isRecord(value)) return false
  return (
    nonEmptyText(value.ownerId) &&
    positiveInteger(value.epoch) &&
    typeof value.expiresAt === 'number' &&
    Number.isFinite(value.expiresAt) &&
    optionalText(value.storeRevision) === true
  )
}

function copyLease(lease: RuntimeLease): RuntimeLease {
  return {
    ownerId: lease.ownerId,
    epoch: lease.epoch,
    expiresAt: lease.expiresAt,
    storeRevision: lease.storeRevision,
  }
}

function parseBoundaries(value: unknown): DecisionBoundaries | undefined {
  if (!isRecord(value)) return undefined
  if (
    !nonNegativeInteger(value.runtimeEpoch) ||
    !nonNegativeInteger(value.workspaceGeneration) ||
    !nonNegativeInteger(value.ownerFrontier) ||
    !nonNegativeInteger(value.evaluatedThrough)
  ) {
    return undefined
  }
  if (
    !optionalText(value.definitionsRevision) ||
    !optionalText(value.storeRevision) ||
    !optionalText(value.changeRevision) ||
    !optionalText(value.evidenceRevision)
  ) {
    return undefined
  }
  return Object.freeze({
    runtimeEpoch: value.runtimeEpoch,
    workspaceGeneration: value.workspaceGeneration,
    definitionsRevision: value.definitionsRevision,
    storeRevision: value.storeRevision,
    changeRevision: value.changeRevision,
    evidenceRevision: value.evidenceRevision,
    ownerFrontier: value.ownerFrontier,
    evaluatedThrough: value.evaluatedThrough,
  })
}

function sameBoundaries(left: DecisionBoundaries, right: DecisionBoundaries): boolean {
  return (
    left.runtimeEpoch === right.runtimeEpoch &&
    left.workspaceGeneration === right.workspaceGeneration &&
    left.definitionsRevision === right.definitionsRevision &&
    left.storeRevision === right.storeRevision &&
    left.changeRevision === right.changeRevision &&
    left.evidenceRevision === right.evidenceRevision &&
    left.ownerFrontier === right.ownerFrontier &&
    left.evaluatedThrough === right.evaluatedThrough
  )
}

function sameDecision(left: PreparedDecision, right: PreparedDecision): boolean {
  return (
    left.scopeId === right.scopeId &&
    left.operation === right.operation &&
    left.verdict === right.verdict &&
    left.operationFingerprint === right.operationFingerprint &&
    left.expiresAt === right.expiresAt &&
    left.authorizationId === right.authorizationId &&
    sameBoundaries(left.boundaries, right.boundaries)
  )
}

function parseFrontiers(value: unknown): readonly ProducerFrontier[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_FRONTIERS) return undefined
  const frontiers: ProducerFrontier[] = []
  for (const entry of value) {
    if (!isRecord(entry)) return undefined
    if (
      !nonEmptyText(entry.producerId) ||
      !nonNegativeInteger(entry.producerEpoch) ||
      !nonNegativeInteger(entry.sequence)
    ) {
      return undefined
    }
    frontiers.push(
      Object.freeze({
        producerId: entry.producerId,
        producerEpoch: entry.producerEpoch,
        sequence: entry.sequence,
      }),
    )
  }
  return Object.freeze(frontiers)
}

function normalizeAuthority(value: unknown): ProtectedAuthority | undefined {
  if (!isRecord(value) || !nonEmptyText(value.scopeId)) return undefined
  const boundaries = parseBoundaries(value.boundaries)
  if (boundaries === undefined) return undefined
  let requiredFrontiers: readonly RequiredProducerFrontier[] | undefined
  if (value.requiredFrontiers !== undefined) {
    const parsed = parseFrontiers(value.requiredFrontiers)
    if (parsed === undefined) return undefined
    requiredFrontiers = parsed
  }
  let approvedRefs: readonly string[] | undefined
  if (value.approvedRefs !== undefined) {
    if (!Array.isArray(value.approvedRefs) || value.approvedRefs.length > 64) return undefined
    const seen = new Set<string>()
    const refs: string[] = []
    for (const ref of value.approvedRefs) {
      if (!validRefName(ref) || seen.has(ref)) return undefined
      seen.add(ref)
      refs.push(ref)
    }
    approvedRefs = Object.freeze(refs)
  }
  return Object.freeze({
    scopeId: value.scopeId,
    boundaries,
    ...(requiredFrontiers === undefined ? {} : { requiredFrontiers }),
    ...(approvedRefs === undefined ? {} : { approvedRefs }),
  })
}

function validRefName(value: unknown): value is string {
  return (
    nonEmptyText(value, 256) &&
    !/\s/u.test(value) &&
    !value.startsWith('-') &&
    !value.includes('..') &&
    !value.includes('\0')
  )
}

function normalizeRefUpdates(value: unknown): readonly ProtectedRefUpdate[] | undefined {
  if (!Array.isArray(value) || value.length > 64) return undefined
  const seen = new Set<string>()
  const updates: ProtectedRefUpdate[] = []
  for (const entry of value) {
    if (!isRecord(entry)) return undefined
    if (
      !validRefName(entry.ref) ||
      typeof entry.expectedOldSha !== 'string' ||
      !SHA_PATTERN.test(entry.expectedOldSha) ||
      typeof entry.newSha !== 'string' ||
      !SHA_PATTERN.test(entry.newSha) ||
      seen.has(entry.ref)
    ) {
      return undefined
    }
    seen.add(entry.ref)
    updates.push(
      Object.freeze({
        ref: entry.ref,
        expectedOldSha: entry.expectedOldSha,
        newSha: entry.newSha,
      }),
    )
  }
  return Object.freeze(updates)
}

function sameRefUpdates(
  left: readonly ProtectedRefUpdate[],
  right: readonly ProtectedRefUpdate[],
): boolean {
  if (left.length !== right.length) return false
  return left.every((update, index) => {
    const other = right[index]
    return (
      other !== undefined &&
      update.ref === other.ref &&
      update.expectedOldSha === other.expectedOldSha &&
      update.newSha === other.newSha
    )
  })
}

function refUpdateApproval(
  operation: ProtectedOperation,
  authority: ProtectedAuthority,
  updates: readonly ProtectedRefUpdate[],
): ProtectedHostRefusal | undefined {
  if (updates.length === 0) return undefined
  if (operation !== 'managed-merge') {
    return deny(
      'ref-unauthorized',
      `the protected ${operation} authorization cannot transition Git refs`,
    )
  }
  for (const update of updates) {
    if (!update.ref.startsWith('refs/heads/')) {
      return deny(
        'ref-unauthorized',
        `the protected ${operation} target ${update.ref} is not an approved branch ref`,
      )
    }
    if (authority.approvedRefs?.includes(update.ref) !== true) {
      return deny(
        'ref-unauthorized',
        `the protected ${operation} authorization is not approved to update ${update.ref}`,
      )
    }
  }
  return undefined
}

function parseStoreBody(value: unknown): ProtectedStoreBody | undefined {
  if (!isRecord(value)) return undefined
  if (
    !nonEmptyText(value.workspace) ||
    !nonEmptyText(value.storeRevision) ||
    !optionalText(value.changeRevision) ||
    !optionalText(value.evidenceRevision) ||
    !nonNegativeInteger(value.ownerFrontier) ||
    !nonNegativeInteger(value.evaluatedThrough) ||
    !nonEmptyText(value.head) ||
    !nonEmptyText(value.inputDigest)
  ) {
    return undefined
  }
  const frontiers = parseFrontiers(value.frontiers)
  if (frontiers === undefined) return undefined
  let refs: Readonly<Record<string, string>> | undefined
  if (value.refs !== undefined) {
    if (!isRecord(value.refs)) return undefined
    const entries = Object.entries(value.refs)
    if (entries.length > MAX_REFS) return undefined
    const normalized = Object.create(null) as Record<string, string>
    for (const [ref, sha] of entries) {
      if (!validRefName(ref) || !nonEmptyText(sha, 256)) return undefined
      normalized[ref] = sha
    }
    refs = Object.freeze(normalized)
  }
  return Object.freeze({
    workspace: value.workspace,
    storeRevision: value.storeRevision,
    changeRevision: value.changeRevision,
    evidenceRevision: value.evidenceRevision,
    ownerFrontier: value.ownerFrontier,
    evaluatedThrough: value.evaluatedThrough,
    head: value.head,
    inputDigest: value.inputDigest,
    frontiers,
    ...(refs === undefined ? {} : { refs }),
  })
}

function mapRefTransitionOutcome(outcome: unknown): ProtectedHostRefusal | undefined {
  if (!isRecord(outcome) || typeof outcome.ok !== 'boolean') {
    return deny('ref-transition-failed', 'the protected ref transition returned no outcome')
  }
  if (outcome.ok) return undefined
  const detail =
    typeof outcome.message === 'string' && outcome.message.trim() !== ''
      ? bounded(outcome.message)
      : undefined
  if (outcome.reason === 'stale-sha') {
    return deny(
      'stale-sha',
      detail ?? 'the protected ref transition lost its expected-SHA comparison',
    )
  }
  if (outcome.reason === 'unavailable') {
    return pending('ref-transition-failed', detail ?? 'the protected ref transition is unavailable')
  }
  return deny('ref-transition-failed', detail ?? 'the protected ref transition was refused')
}

/**
 * Host-side guard for protected Workflows, archive, managed-merge and goal-completion actions.
 *
 * `prepare` is synchronous: it only checks the in-memory projection, current lease handle and
 * worker health, then issues a one-time authorization without awaiting a lock, worker or store.
 * `execute` runs its fresh store read and all authority checks under the same
 * `LeaseManager.withFence` lock that spans the protected operation, so a stale owner/epoch,
 * revision, frontier, HEAD, input digest, HMAC, authorization or ref SHA commits nothing.
 */
export class ProtectedExecutionHost {
  readonly executor: ProtectedExecutor
  private readonly projections: ProjectionStore
  private readonly leases: LeaseManager
  private readonly auth: HostAuth
  private readonly readStore: ProtectedStoreReader
  private readonly now: () => number
  private readonly workerHealth: (() => ProtectedWorkerHealth) | undefined
  private readonly canDefer: ((operation: ProtectedOperation) => boolean) | undefined
  private readonly prepared = new Map<string, PreparedContext>()
  private readonly active = new Map<string, ActiveAuthorization>()
  private disposed = false
  private disposedReason = 'protected execution host disposed'

  constructor(options: ProtectedExecutionHostOptions) {
    if (
      !isRecord(options) ||
      typeof options.readStore !== 'function' ||
      typeof options.auth?.verify !== 'function'
    ) {
      throw new TypeError('protected execution host needs projections, leases, auth and readStore')
    }
    this.projections = options.projections
    this.leases = options.leases
    this.auth = options.auth
    this.readStore = options.readStore
    this.now = options.now ?? Date.now
    this.workerHealth = options.workerHealth
    this.canDefer = options.canDefer
    this.executor =
      options.executor ??
      new ProtectedExecutor({
        now: this.now,
        ...(options.idFactory === undefined ? {} : { idFactory: options.idFactory }),
        ...(options.ttlMs === undefined ? {} : { ttlMs: options.ttlMs }),
      })
  }

  /** Phase 1: issue one exact authorization without waiting for a lock, store read or Git. */
  prepare(input: ProtectedPrepareInput): ProtectedPrepareResult {
    const now = this.safeNow()
    if (now === undefined) return deny('revalidation-failed', 'the protected clock is unavailable')
    this.prunePrepared(now)
    if (!isRecord(input)) return deny('invalid-request', 'the protected prepare request is invalid')
    if (!validBinding(input.binding)) {
      return deny('invalid-request', 'the protected binding is incomplete or invalid')
    }
    if (!validLease(input.lease)) return deny('invalid-request', 'the protected lease is invalid')
    const authority = normalizeAuthority(input.authority)
    if (authority === undefined) {
      return deny('invalid-request', 'the protected authority request is invalid')
    }
    const binding = copyBinding(input.binding)
    let canDefer = input.canDefer !== false
    if (canDefer && this.canDefer !== undefined) {
      try {
        canDefer = this.canDefer(binding.operation) === true
      } catch {
        canDefer = false
      }
    }
    if (!canDefer) return PREPARED_RETRY_FALLBACK
    let refUpdates: readonly ProtectedRefUpdate[] = Object.freeze([])
    if (input.refUpdates !== undefined) {
      const normalized = normalizeRefUpdates(input.refUpdates)
      if (normalized === undefined) {
        return deny('invalid-request', 'the protected ref updates are invalid')
      }
      refUpdates = normalized
    }
    const approvalIssue = refUpdateApproval(binding.operation, authority, refUpdates)
    if (approvalIssue !== undefined) return approvalIssue
    if (input.lease.ownerId !== binding.owner || this.leases.ownerId !== binding.owner) {
      return deny('lease-invalid', 'the protected lease is not owned by the bound owner')
    }
    if (input.lease.expiresAt <= now) {
      return pending('lease-expired', 'the protected lease is expired; reacquire and prepare again')
    }
    if (!this.workerReady()) {
      return pending('worker-degraded', 'the workflows worker is degraded; retry after recovery')
    }
    const state = this.checkStateAndDecision(binding, authority, now, 'prepare')
    if (!state.ok) return state
    if (input.lease.storeRevision !== state.decision.boundaries.storeRevision) {
      return deny('lease-fenced', 'the protected lease does not match the prepared store revision')
    }
    let expiresAt = state.decision.expiresAt
    if (input.expiresAt !== undefined) {
      if (
        typeof input.expiresAt !== 'number' ||
        !Number.isFinite(input.expiresAt) ||
        input.expiresAt <= now
      ) {
        return deny('invalid-request', 'the protected authorization deadline is not in the future')
      }
      expiresAt = Math.min(expiresAt, input.expiresAt)
    }
    const grant = this.executor.authorize({ binding, expiresAt })
    if (!grant.ok) return this.mapAuthorizeRefusal(grant)
    if (grant.expiresAt <= now) {
      this.executor.revoke(binding, 'the protected authorization deadline elapsed')
      return deny('authorization-expired', 'the protected authorization expired')
    }
    this.prepared.set(grant.authorizationId, {
      binding,
      authority,
      refUpdates,
      leaseOwner: input.lease.ownerId,
      leaseEpoch: input.lease.epoch,
      authorizationExpiresAt: grant.expiresAt,
    })
    return {
      ok: true,
      status: 'queued',
      authorizationId: grant.authorizationId,
      expiresAt: grant.expiresAt,
    }
  }

  /** Phase 2: revalidate fresh evidence under the lease fence and execute at most once. */
  async execute<T>(input: ProtectedExecuteInput<T>): Promise<ProtectedHostExecutionResult<T>> {
    if (!isRecord(input) || !nonEmptyText(input.authorizationId)) {
      return deny('invalid-request', 'the protected execution request is invalid')
    }
    const authorizationId = input.authorizationId
    const context = this.prepared.get(authorizationId)
    if (context === undefined) {
      return deny(
        'authorization-invalid',
        'the protected authorization is missing, revoked, or already consumed',
      )
    }
    // Consume the host context synchronously so concurrent contenders never both fence.
    this.prepared.delete(authorizationId)
    const at = this.safeNow()
    if (at !== undefined) this.prunePrepared(at)
    if (at === undefined) {
      const issue = deny('revalidation-failed', 'the protected clock is unavailable')
      await this.burnAuthorization(authorizationId, context.binding, issue.reason)
      return issue
    }
    if (context.authorizationExpiresAt <= at) {
      const issue = deny('authorization-expired', 'the protected authorization expired')
      await this.burnAuthorization(authorizationId, context.binding, issue.reason)
      return issue
    }
    const shapeError = this.validateExecuteInput(input)
    if (shapeError !== undefined) {
      await this.burnAuthorization(authorizationId, context.binding, shapeError.reason)
      return shapeError
    }
    const requestedUpdates = normalizeRefUpdates(input.refUpdates ?? []) ?? []
    if (!sameRefUpdates(requestedUpdates, context.refUpdates)) {
      const issue = deny(
        'ref-unauthorized',
        'the protected ref updates do not match the prepared authorization',
      )
      await this.burnAuthorization(authorizationId, context.binding, issue.reason)
      return issue
    }
    const binding = copyBinding(input.binding)
    const lease = copyLease(input.lease)
    if (
      lease.ownerId !== context.leaseOwner ||
      lease.epoch !== context.leaseEpoch ||
      lease.ownerId !== binding.owner ||
      this.leases.ownerId !== binding.owner
    ) {
      const issue = deny('lease-fenced', 'the protected lease owner or epoch changed')
      await this.burnAuthorization(authorizationId, context.binding, issue.reason)
      return issue
    }
    const updates = context.refUpdates
    let captured: ProtectedHostRefusal | undefined
    let verified: VerifiedCommit | undefined
    const active: ActiveAuthorization = {
      binding: context.binding,
      revokedReason: undefined,
    }
    const fail = (issue: ProtectedHostRefusal) => {
      captured = issue
      return { ok: false as const, status: issue.status, reason: issue.reason }
    }
    this.active.set(authorizationId, active)
    try {
      return await this.leases.withFence(lease, async (fencedLease) => {
        const outcome = await this.executor.execute<T>({
          authorizationId,
          binding,
          revalidate: async (currentBinding) => {
            try {
              const initial = this.liveCommitGuard(
                active,
                undefined,
                currentBinding,
                context,
                fencedLease,
              )
              if (initial !== undefined) return fail(initial)
              let signed: SignedProtectedStore | undefined
              try {
                signed = await this.readStore()
              } catch {
                return fail(
                  pending('store-unreadable', 'the protected store could not be read; retry later'),
                )
              }
              if (signed === undefined || signed === null) {
                return fail(
                  pending('store-unreadable', 'the protected store is unavailable; retry later'),
                )
              }
              const verification = this.verifyStore(signed)
              if (!verification.ok) return fail(verification.refusal)
              const afterRead = this.safeNow()
              if (afterRead === undefined) {
                return fail(deny('revalidation-failed', 'the protected clock is unavailable'))
              }
              if (fencedLease.expiresAt <= afterRead) {
                return fail(deny('lease-fenced', 'the protected lease expired during revalidation'))
              }
              if (!this.workerReady()) {
                return fail(
                  pending(
                    'worker-degraded',
                    'the workflows worker is degraded; retry after recovery',
                  ),
                )
              }
              const fresh = this.checkStateAndDecision(
                currentBinding,
                context.authority,
                afterRead,
                'execute',
              )
              if (!fresh.ok) return fail(fresh)
              const storeIssue = this.checkFreshStore(
                verification.body,
                fresh.decision,
                currentBinding,
                fencedLease,
              )
              if (storeIssue !== undefined) return fail(storeIssue)
              if (verification.body.refs?.HEAD !== undefined) {
                if (verification.body.refs.HEAD !== verification.body.head) {
                  return fail(
                    deny('integrity-failed', 'the protected store HEAD reference is inconsistent'),
                  )
                }
              }
              const validation = validateProducerFrontiers(
                verification.body.frontiers,
                context.authority.requiredFrontiers ?? [],
              )
              if (!validation.ok) {
                return fail(
                  pending(
                    'frontier-unconfirmed',
                    `protected producer frontier is unconfirmed: ${validation.gaps.join(', ')}`,
                  ),
                )
              }
              const refIssue = this.checkExpectedRefs(verification.body, updates)
              if (refIssue !== undefined) return fail(refIssue)
              verified = { decision: fresh.decision, lease: copyLease(fencedLease) }
              if (updates.length > 0) {
                const transition = input.refTransition
                if (transition === undefined) {
                  return fail(
                    deny('invalid-request', 'the protected ref transition callback is missing'),
                  )
                }
                const liveBefore = this.liveCommitGuard(
                  active,
                  verified,
                  currentBinding,
                  context,
                  fencedLease,
                )
                if (liveBefore !== undefined) return fail(liveBefore)
                let transitionOutcome: ProtectedRefTransitionOutcome
                try {
                  transitionOutcome = await transition(updates, copyBinding(currentBinding))
                } catch (error) {
                  return fail(
                    deny(
                      'ref-transition-failed',
                      `protected ref transition failed: ${errorText(error)}`,
                    ),
                  )
                }
                const transitionIssue = mapRefTransitionOutcome(transitionOutcome)
                if (transitionIssue !== undefined) return fail(transitionIssue)
                const liveAfter = this.liveCommitGuard(
                  active,
                  verified,
                  currentBinding,
                  context,
                  fencedLease,
                )
                if (liveAfter !== undefined) return fail(liveAfter)
              }
              return { ok: true as const, binding: copyBinding(currentBinding) }
            } catch (error) {
              return fail(
                deny('revalidation-failed', `protected revalidation failed: ${errorText(error)}`),
              )
            }
          },
          operation: async (currentBinding) => {
            const issue = this.liveCommitGuard(
              active,
              verified,
              currentBinding,
              context,
              fencedLease,
            )
            if (issue !== undefined) throw new ProtectedCommitAbort(issue)
            try {
              return await input.operation(copyBinding(currentBinding))
            } catch (error) {
              throw new ProtectedCommitAbort(
                deny('operation-failed', `protected operation failed: ${errorText(error)}`),
              )
            }
          },
        })
        if (outcome.ok) return { ok: true as const, value: outcome.value }
        return captured ?? this.mapExecutorRefusal(outcome)
      })
    } catch (error) {
      if (error instanceof ProtectedCommitAbort) return error.refusal
      if (error instanceof LeaseBusyError || error instanceof LeaseFenceError) {
        const issue =
          error instanceof LeaseBusyError
            ? pending('lease-busy', 'the protected lease lock is busy; prepare and retry')
            : deny('lease-fenced', 'the protected lease is stale or fenced')
        await this.burnAuthorization(authorizationId, context.binding, issue.reason)
        return issue
      }
      const issue = deny('revalidation-failed', `protected execution failed: ${errorText(error)}`)
      await this.burnAuthorization(authorizationId, context.binding, issue.reason)
      return issue
    } finally {
      this.active.delete(authorizationId)
    }
  }

  /** Revoke pending or in-flight authorizations, for example on Stop, cancel or external write. */
  revoke(match?: ProtectedRevocation, reason = 'protected authorization revoked'): number {
    if (match === undefined) {
      this.prepared.clear()
    } else {
      for (const [id, context] of this.prepared) {
        if (matchesRevocation(context.binding, match)) this.prepared.delete(id)
      }
    }
    for (const record of this.active.values()) {
      if (matchesRevocation(record.binding, match) && record.revokedReason === undefined) {
        record.revokedReason = reason
      }
    }
    return this.executor.revoke(match, reason)
  }

  dispose(reason = 'protected execution host disposed'): void {
    if (!this.disposed) {
      this.disposed = true
      this.disposedReason = reason
    }
    this.prepared.clear()
    for (const record of this.active.values()) {
      if (record.revokedReason === undefined) record.revokedReason = reason
    }
    this.executor.dispose(reason)
  }

  private safeNow(): number | undefined {
    try {
      const value = this.now()
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined
    } catch {
      return undefined
    }
  }

  private workerReady(): boolean {
    if (this.workerHealth === undefined) return true
    try {
      return this.workerHealth() === 'ready'
    } catch {
      return false
    }
  }

  private prunePrepared(now: number): void {
    for (const [id, context] of this.prepared) {
      if (context.authorizationExpiresAt <= now) this.prepared.delete(id)
    }
  }

  private checkStateAndDecision(
    binding: ProtectedBinding,
    authority: ProtectedAuthority,
    now: number,
    phase: 'prepare' | 'execute',
  ): AuthorityCheck {
    const projection = this.projections.snapshot(binding.workspace, {
      decisions: 4096,
      poisonedEventIds: 4096,
      leases: 4096,
      invalidatedScopes: 4096,
      workspaces: 1,
    })
    const definitions = projection.definitionsState
    if (definitions.state === 'failed') {
      const detail =
        definitions.error !== undefined && definitions.error.trim() !== ''
          ? `: ${bounded(definitions.error)}`
          : ''
      return pending('definitions-failed', `workflows definitions failed to load${detail}`)
    }
    if (definitions.state !== 'ready' && definitions.state !== 'empty') {
      return pending('definitions-pending', 'workflows definitions are not ready')
    }
    if (projection.unresolvedOverflow) {
      return pending('unresolved-authority', 'unresolved workflow events block protected authority')
    }
    const boundaries = authority.boundaries
    const stale = (field: string): ProtectedHostRefusal =>
      phase === 'prepare'
        ? pending('decision-stale', `the protected ${field} changed; prepare again`)
        : deny('revision-changed', `the protected ${field} changed before commit`)
    if (projection.runtimeEpoch !== boundaries.runtimeEpoch) return stale('runtime epoch')
    if (projection.generation !== boundaries.workspaceGeneration) {
      return stale('workspace generation')
    }
    if (
      projection.definitionsRevision !== boundaries.definitionsRevision ||
      definitions.revision !== boundaries.definitionsRevision
    ) {
      return stale('definitions revision')
    }
    if (projection.storeRevision !== boundaries.storeRevision) return stale('store revision')
    const request: GateRequest = {
      scopeId: authority.scopeId,
      operation: binding.operation,
      operationFingerprint: binding.operationFingerprint,
      boundaries,
      now,
    }
    const decision = this.projections.lookupDecision(binding.workspace, request)
    if (decision === undefined) {
      const stored = projection.decisions.find(
        (entry) =>
          entry.scopeId === authority.scopeId &&
          entry.operation === binding.operation &&
          entry.operationFingerprint === binding.operationFingerprint,
      )
      if (stored !== undefined) {
        if (stored.verdict === 'DENY') {
          return deny('decision-denied', stored.reason.trim() || 'the protected decision denied it')
        }
        if (stored.verdict === 'PENDING') {
          return pending(
            'decision-pending',
            stored.reason.trim() || 'the protected decision is pending',
          )
        }
        if (stored.expiresAt <= now) {
          return phase === 'prepare'
            ? pending('decision-expired', 'the protected prepared decision expired')
            : deny('decision-expired', 'the protected prepared decision expired before commit')
        }
        return phase === 'prepare'
          ? pending('decision-stale', 'the protected prepared decision is stale; prepare again')
          : deny('decision-stale', 'the protected prepared decision changed before commit')
      }
      return phase === 'prepare'
        ? pending('decision-unavailable', 'the protected prepared decision is not available')
        : deny('decision-unavailable', 'the protected prepared decision is no longer available')
    }
    if (!sameBoundaries(decision.boundaries, authority.boundaries)) {
      return phase === 'prepare'
        ? pending('decision-stale', 'the protected prepared decision is stale; prepare again')
        : deny('decision-stale', 'the protected prepared decision changed before commit')
    }
    if (decision.expiresAt <= now) {
      return phase === 'prepare'
        ? pending('decision-expired', 'the protected prepared decision expired')
        : deny('decision-expired', 'the protected prepared decision expired before commit')
    }
    return { ok: true, projection, decision }
  }

  private verifyStore(signed: unknown): StoreVerification {
    if (!isRecord(signed) || !isRecord(signed.body) || typeof signed.signature !== 'string') {
      return {
        ok: false,
        refusal: deny('integrity-failed', 'the protected store evidence is unsigned or malformed'),
      }
    }
    let authentic = false
    try {
      authentic = this.auth.verify(PROTECTED_STORE_DOMAIN, signed.body, signed.signature)
    } catch {
      authentic = false
    }
    if (!authentic) {
      return {
        ok: false,
        refusal: deny('integrity-failed', 'the protected store signature is missing or invalid'),
      }
    }
    const body = parseStoreBody(signed.body)
    if (body === undefined) {
      return {
        ok: false,
        refusal: deny('integrity-failed', 'the protected store evidence is malformed'),
      }
    }
    return { ok: true, body }
  }

  private checkFreshStore(
    body: ProtectedStoreBody,
    decision: PreparedDecision,
    binding: ProtectedBinding,
    lease: RuntimeLease,
  ): ProtectedHostRefusal | undefined {
    if (body.workspace !== binding.workspace) {
      return deny('binding-changed', 'the protected store belongs to another workspace')
    }
    const boundaries = decision.boundaries
    if (body.storeRevision !== boundaries.storeRevision) {
      return deny('revision-changed', 'the protected store revision changed before commit')
    }
    if (lease.storeRevision !== body.storeRevision) {
      return deny('lease-fenced', 'the protected lease store revision changed before commit')
    }
    if (body.changeRevision !== boundaries.changeRevision) {
      return deny('revision-changed', 'the protected change revision changed before commit')
    }
    if (body.evidenceRevision !== boundaries.evidenceRevision) {
      return deny('revision-changed', 'the protected evidence revision changed before commit')
    }
    if (body.ownerFrontier !== boundaries.ownerFrontier) {
      return deny('frontier-changed', 'the protected owner frontier changed before commit')
    }
    if (body.evaluatedThrough !== boundaries.evaluatedThrough) {
      return deny('frontier-changed', 'the protected evaluated frontier changed before commit')
    }
    if (body.head !== binding.head) {
      return deny('head-changed', 'the protected HEAD changed before commit')
    }
    if (body.inputDigest !== binding.inputDigest) {
      return deny('input-changed', 'the protected input digest changed before commit')
    }
    return undefined
  }

  private checkExpectedRefs(
    body: ProtectedStoreBody,
    updates: readonly ProtectedRefUpdate[],
  ): ProtectedHostRefusal | undefined {
    for (const update of updates) {
      const current = update.ref === 'HEAD' ? body.head : body.refs?.[update.ref]
      if (current === undefined) {
        return deny('stale-sha', `the protected ref ${update.ref} is unavailable`)
      }
      if (current !== update.expectedOldSha) {
        return deny(
          'stale-sha',
          `the protected ref ${update.ref} no longer matches the expected SHA`,
        )
      }
    }
    return undefined
  }

  private liveCommitGuard(
    active: ActiveAuthorization,
    verified: VerifiedCommit | undefined,
    binding: ProtectedBinding,
    context: PreparedContext,
    lease: RuntimeLease,
  ): ProtectedHostRefusal | undefined {
    if (this.disposed) return deny('disposed', this.disposedReason)
    if (active.revokedReason !== undefined) {
      return deny('authorization-revoked', active.revokedReason)
    }
    const now = this.safeNow()
    if (now === undefined) {
      return deny('revalidation-failed', 'the protected clock is unavailable')
    }
    if (
      lease.ownerId !== binding.owner ||
      lease.ownerId !== this.leases.ownerId ||
      lease.epoch !== context.leaseEpoch ||
      this.leases.ownerId !== binding.owner
    ) {
      return deny('lease-fenced', 'the protected lease owner or epoch changed before commit')
    }
    if (lease.expiresAt <= now) {
      return deny('lease-fenced', 'the protected lease expired before commit')
    }
    if (context.authorizationExpiresAt <= now) {
      return deny('authorization-expired', 'the protected authorization expired before commit')
    }
    if (!this.workerReady()) {
      return pending('worker-degraded', 'the workflows worker is degraded; retry after recovery')
    }
    const state = this.checkStateAndDecision(binding, context.authority, now, 'execute')
    if (!state.ok) return state
    if (verified !== undefined && !sameDecision(state.decision, verified.decision)) {
      return deny('decision-stale', 'the protected prepared decision changed before commit')
    }
    if (lease.storeRevision !== state.decision.boundaries.storeRevision) {
      return deny('lease-fenced', 'the protected lease store revision changed before commit')
    }
    return undefined
  }

  private validateExecuteInput(
    input: ProtectedExecuteInput<unknown>,
  ): ProtectedHostRefusal | undefined {
    if (!validBinding(input.binding)) {
      return deny('invalid-request', 'the protected binding is incomplete or invalid')
    }
    if (!validLease(input.lease)) return deny('invalid-request', 'the protected lease is invalid')
    if (typeof input.operation !== 'function') {
      return deny('invalid-request', 'the protected operation callback is missing')
    }
    if (input.refUpdates !== undefined) {
      const updates = normalizeRefUpdates(input.refUpdates)
      if (updates === undefined) {
        return deny('invalid-request', 'the protected ref updates are invalid')
      }
      if (updates.length > 0 && typeof input.refTransition !== 'function') {
        return deny('invalid-request', 'the protected ref transition callback is missing')
      }
    } else if (input.refTransition !== undefined && typeof input.refTransition !== 'function') {
      return deny('invalid-request', 'the protected ref transition callback is invalid')
    }
    return undefined
  }

  private async burnAuthorization(
    authorizationId: string,
    binding: ProtectedBinding,
    reason: string,
  ): Promise<void> {
    try {
      await this.executor.execute({
        authorizationId,
        binding,
        revalidate: () => ({ ok: false, status: 'DENY', reason }),
        operation: () => {
          throw new Error('a burned authorization cannot execute')
        },
      })
    } catch {
      // Missing, revoked or already consumed authorizations already refuse execution.
    }
  }

  private mapAuthorizeRefusal(
    result: Extract<ProtectedAuthorizationResult, { ok: false }>,
  ): ProtectedHostRefusal {
    const reason = bounded(result.reason)
    if (/disposed|unloaded/u.test(reason)) return deny('disposed', reason)
    if (/deadline|missing|incomplete|invalid|unavailable/u.test(reason)) {
      return deny('invalid-request', reason)
    }
    return deny('authorization-invalid', reason)
  }

  private mapExecutorRefusal(
    outcome: Extract<ProtectedExecutionResult<never>, { ok: false }>,
  ): ProtectedHostRefusal {
    const reason = bounded(outcome.reason)
    if (/expired/u.test(reason)) return deny('authorization-expired', reason)
    if (/changed/u.test(reason)) return deny('binding-changed', reason)
    if (/missing|revoked, or already consumed|already in progress|already consumed/u.test(reason)) {
      return deny('authorization-invalid', reason)
    }
    if (/disposed|unloaded/u.test(reason)) return deny('disposed', reason)
    if (/stop|revok|cancel|dispose|unload/iu.test(reason)) {
      return deny('authorization-revoked', reason)
    }
    if (outcome.status === 'PENDING') return pending('decision-pending', reason)
    return deny('revalidation-failed', reason)
  }
}
