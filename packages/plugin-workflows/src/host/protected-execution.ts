import { randomUUID } from 'node:crypto'
import type { ProtectedOperation } from './runtime/contracts.js'

/**
 * In-memory two-phase guard for protected Workflows side effects.
 *
 * Phase 1 (`authorize`) binds an exact operation and actor context to a one-time
 * authorization. Phase 2 (`execute`) revalidates freshly read evidence immediately
 * before invoking the protected operation; missing, stale, changed or revoked
 * evidence refuses execution and burns the authorization. The module performs no
 * I/O and never turns a cached ALLOW into permission to execute.
 */

export interface ProtectedBinding {
  readonly workspace: string
  readonly session: string
  readonly turn: string
  readonly generation: number
  readonly callId: string
  readonly owner: string
  readonly head: string
  readonly inputDigest: string
  readonly operation: ProtectedOperation
  readonly operationFingerprint: string
}

export type ProtectedRefusalStatus = 'PENDING' | 'DENY'

export type ProtectedEvidence =
  | { readonly ok: true; readonly binding: ProtectedBinding }
  | { readonly ok: false; readonly status?: ProtectedRefusalStatus; readonly reason: string }

export interface ProtectedAuthorizeInput {
  readonly binding: ProtectedBinding
  /** Absolute deadline (for example the prepared decision expiry); clamped by ttlMs. */
  readonly expiresAt?: number
}

export interface ProtectedExecuteInput<T> {
  readonly authorizationId: string
  readonly binding: ProtectedBinding
  /**
   * Must freshly read current revision, ownership, producer frontiers and exact
   * inputs under the caller's lock and return the observed binding. Throwing or
   * returning anything other than exact `ok: true` evidence refuses commit.
   */
  readonly revalidate: (binding: ProtectedBinding) => ProtectedEvidence | Promise<ProtectedEvidence>
  /** Invoked synchronously only after exact revalidation and final rechecks. */
  readonly operation: (binding: ProtectedBinding) => T | Promise<T>
}

export type ProtectedAuthorizationResult =
  | {
      readonly ok: true
      readonly status: 'queued'
      readonly authorizationId: string
      readonly expiresAt: number
    }
  | { readonly ok: false; readonly status: 'DENY'; readonly reason: string }

export type ProtectedExecutionResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly status: ProtectedRefusalStatus; readonly reason: string }

export interface ProtectedExecutorOptions {
  /** Deterministic clock for tests; defaults to Date.now. */
  readonly now?: () => number
  /** Deterministic authorization token source for tests. */
  readonly idFactory?: () => string
  /** Maximum authorization lifetime in milliseconds. */
  readonly ttlMs?: number
}

export type ProtectedRevocation = Partial<ProtectedBinding>

interface AuthorizationRecord {
  readonly id: string
  readonly binding: ProtectedBinding
  readonly expiresAt: number
  state: 'issued' | 'running' | 'revoked' | 'done'
  revokedReason?: string
}

const DEFAULT_TTL_MS = 30_000
const TEXT_FIELDS = [
  'workspace',
  'session',
  'turn',
  'callId',
  'owner',
  'head',
  'inputDigest',
  'operation',
  'operationFingerprint',
] as const

function bounded(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.slice(0, 300)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function bindingError(binding: unknown): string | undefined {
  if (!isRecord(binding)) return 'binding is missing'
  for (const field of TEXT_FIELDS) {
    const value = binding[field]
    if (typeof value !== 'string' || value.trim() === '') return `${field} is missing`
  }
  const generation = binding.generation
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0) {
    return 'generation is invalid'
  }
  return undefined
}

function copyBinding(binding: ProtectedBinding): ProtectedBinding {
  return {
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
  }
}

function bindingMismatch(expected: ProtectedBinding, actual: unknown): string | undefined {
  const invalid = bindingError(actual)
  if (invalid !== undefined) return invalid
  const observed = actual as ProtectedBinding
  for (const field of TEXT_FIELDS) {
    if (expected[field] !== observed[field]) return `the protected ${field} changed`
  }
  if (expected.generation !== observed.generation) return 'the protected generation changed'
  return undefined
}

function matchesRevocation(
  binding: ProtectedBinding,
  match: ProtectedRevocation | undefined,
): boolean {
  if (match === undefined) return true
  if (!isRecord(match)) return true
  for (const field of TEXT_FIELDS) {
    const expected = match[field]
    if (expected !== undefined && binding[field] !== expected) return false
  }
  if (match.generation !== undefined && binding.generation !== match.generation) return false
  return true
}

function refused<T>(status: ProtectedRefusalStatus, reason: string): ProtectedExecutionResult<T> {
  return { ok: false, status, reason }
}

function deniedAuthorization(reason: string): ProtectedAuthorizationResult {
  return { ok: false, status: 'DENY', reason }
}

export class ProtectedExecutor {
  private readonly entries = new Map<string, AuthorizationRecord>()
  private readonly now: () => number
  private readonly idFactory: () => string
  private readonly ttlMs: number
  private disposed = false
  private disposedReason = 'protected executor disposed'

  constructor(options: ProtectedExecutorOptions = {}) {
    this.now = options.now ?? Date.now
    this.idFactory = options.idFactory ?? (() => `auth_${randomUUID()}`)
    const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error('ttlMs must be positive')
    this.ttlMs = ttlMs
  }

  private time(): number | undefined {
    const value = this.now()
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined
  }

  private pruneExpired(at: number): void {
    for (const [id, record] of this.entries) {
      if (record.state === 'issued' && record.expiresAt <= at) this.entries.delete(id)
    }
  }

  private invalidate(record: AuthorizationRecord, reason: string): void {
    record.state = 'revoked'
    record.revokedReason = reason
    if (this.entries.get(record.id) === record) this.entries.delete(record.id)
  }

  private finish(record: AuthorizationRecord): void {
    if (record.state === 'running') record.state = 'done'
    if (this.entries.get(record.id) === record) this.entries.delete(record.id)
  }

  authorize(input: ProtectedAuthorizeInput): ProtectedAuthorizationResult {
    if (this.disposed) return deniedAuthorization(this.disposedReason)
    if (!isRecord(input))
      return deniedAuthorization('the protected authorization request is missing')
    const invalid = bindingError(input.binding)
    if (invalid !== undefined) return deniedAuthorization(`the protected ${invalid}`)
    const at = this.time()
    if (at === undefined) {
      return deniedAuthorization('the protected authorization clock is unavailable')
    }
    let deadline = at + this.ttlMs
    if (input.expiresAt !== undefined) {
      if (
        typeof input.expiresAt !== 'number' ||
        !Number.isFinite(input.expiresAt) ||
        input.expiresAt <= at
      ) {
        return deniedAuthorization('the protected authorization deadline is not in the future')
      }
      deadline = Math.min(deadline, input.expiresAt)
    }
    this.pruneExpired(at)
    let id: unknown
    try {
      id = this.idFactory()
    } catch (error) {
      return deniedAuthorization(`the protected authorization id is unavailable: ${bounded(error)}`)
    }
    if (typeof id !== 'string' || id.trim() === '') {
      return deniedAuthorization('the protected authorization id is unavailable')
    }
    if (this.entries.has(id)) {
      return deniedAuthorization('the protected authorization id is already in use')
    }
    const binding = Object.freeze(copyBinding(input.binding))
    this.entries.set(id, { id, binding, expiresAt: deadline, state: 'issued' })
    return { ok: true, status: 'queued', authorizationId: id, expiresAt: deadline }
  }

  async execute<T>(input: ProtectedExecuteInput<T>): Promise<ProtectedExecutionResult<T>> {
    if (this.disposed) return refused('DENY', this.disposedReason)
    if (!isRecord(input)) return refused('DENY', 'the protected execution request is missing')
    const authorizationId = input.authorizationId
    if (typeof authorizationId !== 'string' || authorizationId.trim() === '') {
      return refused('DENY', 'the protected authorization id is missing')
    }
    const record = this.entries.get(authorizationId)
    if (record === undefined) {
      return refused('DENY', 'the protected authorization is missing, revoked, or already consumed')
    }
    if (record.state !== 'issued') {
      return refused('DENY', 'the protected authorization is already in progress or consumed')
    }
    const mismatch = bindingMismatch(record.binding, input.binding)
    if (mismatch !== undefined) {
      this.invalidate(record, mismatch)
      return refused('DENY', mismatch)
    }
    const at = this.time()
    if (at === undefined) {
      const reason = 'the protected authorization clock is unavailable'
      this.invalidate(record, reason)
      return refused('DENY', reason)
    }
    if (record.expiresAt <= at) {
      const reason = 'the protected authorization expired'
      this.invalidate(record, reason)
      return refused('DENY', reason)
    }
    if (typeof input.revalidate !== 'function' || typeof input.operation !== 'function') {
      const reason = 'the protected operation is missing revalidation or execution evidence'
      this.invalidate(record, reason)
      return refused('DENY', reason)
    }

    // Consume synchronously before any await: only one contender can proceed.
    record.state = 'running'

    let evidence: unknown
    try {
      evidence = await input.revalidate(record.binding)
    } catch (error) {
      const reason = `protected revalidation failed: ${bounded(error)}`
      this.invalidate(record, reason)
      return refused('DENY', reason)
    }
    if (!isRecord(evidence)) {
      const reason = 'protected revalidation returned no evidence'
      this.invalidate(record, reason)
      return refused('DENY', reason)
    }
    if (evidence.ok !== true) {
      const status: ProtectedRefusalStatus = evidence.status === 'PENDING' ? 'PENDING' : 'DENY'
      const reason =
        typeof evidence.reason === 'string' && evidence.reason.trim() !== ''
          ? evidence.reason
          : 'protected revalidation refused the operation'
      this.invalidate(record, reason)
      return refused(status, reason)
    }
    const evidenceMismatch = bindingMismatch(record.binding, evidence.binding)
    if (evidenceMismatch !== undefined) {
      const reason = evidenceMismatch.startsWith('the protected')
        ? evidenceMismatch
        : `protected revalidation evidence is incomplete: ${evidenceMismatch}`
      this.invalidate(record, reason)
      return refused('DENY', reason)
    }

    // Final synchronous checks: revocation or expiry during async revalidation must win.
    if (this.disposed || record.state !== 'running') {
      const reason = record.revokedReason ?? 'the protected authorization was revoked before commit'
      this.invalidate(record, reason)
      return refused('DENY', reason)
    }
    const beforeCommit = this.time()
    if (beforeCommit === undefined) {
      const reason = 'the protected authorization clock is unavailable'
      this.invalidate(record, reason)
      return refused('DENY', reason)
    }
    if (record.expiresAt <= beforeCommit) {
      const reason = 'the protected authorization expired before commit'
      this.invalidate(record, reason)
      return refused('DENY', reason)
    }

    // No await between the checks above and starting the protected operation.
    let value: T
    try {
      value = await input.operation(record.binding)
    } finally {
      this.finish(record)
    }
    return { ok: true, value }
  }

  /** Revokes every pending or in-flight authorization matching the partial binding. */
  revoke(match?: ProtectedRevocation, reason = 'protected authorization revoked'): number {
    let revoked = 0
    for (const [id, record] of this.entries) {
      if (!matchesRevocation(record.binding, match)) continue
      record.state = 'revoked'
      record.revokedReason = reason
      this.entries.delete(id)
      revoked += 1
    }
    return revoked
  }

  /** Revokes everything and refuses all future authorizations and executions. */
  dispose(reason = 'protected executor disposed'): void {
    if (this.disposed) return
    this.disposed = true
    this.disposedReason = reason
    this.revoke(undefined, reason)
  }
}
