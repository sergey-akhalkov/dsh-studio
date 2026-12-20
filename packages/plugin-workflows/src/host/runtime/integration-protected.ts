import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  type ProtectedAuthority,
  type ProtectedExecuteInput,
  ProtectedExecutionHost,
  type ProtectedHostRefusal,
  type ProtectedRefTransition,
  type ProtectedRefUpdate,
  type ProtectedStoreBody,
  signProtectedStore,
} from '../protected-execution-host.js'
import type {
  DecisionBoundaries,
  DefinitionsState,
  PreparedDecision,
  ProtectedOperation,
} from './contracts.js'
import { LeaseManager } from './leases.js'
import { ProjectionStore } from './projections.js'

type ProtectedHostAuth = ConstructorParameters<typeof ProtectedExecutionHost>[0]['auth']
type ProtectedBinding = ProtectedExecuteInput<unknown>['binding']

/** Fresh protected store facts observed from the live workspace. */
export interface ProtectedObservation {
  readonly storeRevision: string
  readonly changeRevision: string
  readonly evidenceRevision: string
  readonly ownerFrontier: number
  readonly evaluatedThrough: number
  readonly head: string
  readonly inputDigest: string
  readonly refs?: Readonly<Record<string, string>>
}

export type ProtectedGateDecision =
  | { readonly allow: true }
  | {
      readonly allow: false
      readonly reason: string
      readonly status?: 'PENDING' | 'DENY'
      readonly code?: ProtectedHostRefusal['code']
      readonly retryable?: boolean
    }

export interface ProtectedActionGate {
  readonly workspace: string
  readonly operation: ProtectedOperation
  readonly session: string
  readonly turn: string
  readonly callId: string
  readonly generation?: number
  readonly scopeId?: string
  readonly operationFingerprint: string
  /** Extra worktrees whose input digests must be bound and revalidated together. */
  readonly auxiliaryWorkspaces?: readonly string[]
  /** When set, prepare refuses PENDING if the freshly observed input digest differs. */
  readonly expectedInputDigest?: string
  readonly definitions?: DefinitionsState
  readonly unresolved?: boolean
  readonly canDefer?: boolean
  readonly refUpdates?: readonly ProtectedRefUpdate[]
  readonly approvedRefs?: readonly string[]
  readonly ttlMs?: number
  readonly expiresAt?: number
  /** Existing synchronous/async gate evaluated before the two-phase guard. */
  readonly gate: () => ProtectedGateDecision | Promise<ProtectedGateDecision>
  /** Background recovery invoked (never awaited) when definitions are not ready. */
  readonly recovery?: () => void | Promise<void>
}

export type ProtectedActionRunRequest<T> = ProtectedActionGate & {
  readonly run: (binding: ProtectedBinding) => T | Promise<T>
  readonly refTransition?: ProtectedRefTransition
}

export interface PreparedProtectedAction {
  readonly workspace: string
  readonly contextKey: string
  readonly authorizationId: string
  readonly binding: ProtectedBinding
  readonly authority: ProtectedAuthority
  readonly refUpdates: readonly ProtectedRefUpdate[]
  readonly lease: NonNullable<Awaited<ReturnType<LeaseManager['acquire']>>>
  readonly expiresAt: number
}

export type ProtectedPrepareOutcome =
  | { readonly ok: true; readonly prepared: PreparedProtectedAction }
  | ProtectedHostRefusal

export type ProtectedActionOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | ProtectedHostRefusal

export interface ProtectedActionCoordinatorOptions {
  readonly observe: (
    workspace: string,
    auxiliaryWorkspaces?: readonly string[],
  ) => Promise<ProtectedObservation | undefined>
  readonly storeRevision: (workspace: string) => string | Promise<string>
  readonly auth: () => Promise<ProtectedHostAuth | undefined>
  readonly workerHealth?: () => 'ready' | 'degraded'
  readonly now?: () => number
  readonly ownerId?: string
  readonly leaseDirectory?: (workspace: string) => string
  readonly ttlMs?: number
}

interface WorkspaceContext {
  readonly projections: ProjectionStore
  readonly leases: LeaseManager
  readonly host: ProtectedExecutionHost
}

const MAX_REASON = 300

function bounded(reason: string): string {
  return reason.length <= MAX_REASON ? reason : reason.slice(0, MAX_REASON)
}

function refusal(
  status: 'PENDING' | 'DENY',
  code: ProtectedHostRefusal['code'],
  retryable: boolean,
  reason: string,
): ProtectedHostRefusal {
  return Object.freeze({ ok: false, status, code, retryable, reason: bounded(reason) })
}

function pending(code: ProtectedHostRefusal['code'], reason: string): ProtectedHostRefusal {
  return refusal('PENDING', code, true, reason)
}

function errorText(error: unknown): string {
  return bounded(error instanceof Error ? error.message : String(error))
}

function normalizeAuxiliaryWorkspaces(
  workspace: string,
  auxiliary: readonly string[] | undefined,
): readonly string[] {
  if (auxiliary === undefined) return []
  return [...new Set(auxiliary.filter((entry) => entry !== '' && entry !== workspace))].sort()
}

function coordinatorContextKey(workspace: string, auxiliary: readonly string[]): string {
  return [workspace, ...auxiliary].join('\u0000')
}

/**
 * Live two-phase guard for protected Workflows side effects.
 *
 * Phase 1 (`prepareProtected`) evaluates the existing gate, takes a real
 * per-workspace lease, seeds one exact ALLOW decision in a ProjectionStore and
 * asks ProtectedExecutionHost for a one-time authorization. Phase 2
 * (`executeProtected`) re-reads and verifies freshly signed store evidence under
 * the same lease lock before invoking the side effect at most once.
 */
export class ProtectedActionCoordinator {
  private readonly options: ProtectedActionCoordinatorOptions
  private readonly contexts = new Map<string, WorkspaceContext>()
  private readonly managers = new Map<string, LeaseManager>()
  private readonly ownerId: string
  private readonly now: () => number
  private disposed = false

  constructor(options: ProtectedActionCoordinatorOptions) {
    if (typeof options.observe !== 'function') {
      throw new TypeError('protected coordinator needs an observe callback')
    }
    this.options = options
    this.ownerId = options.ownerId ?? `workflows-host:${String(process.pid)}:${randomUUID()}`
    this.now = options.now ?? Date.now
  }

  dispose(reason = 'protected action coordinator disposed'): void {
    if (this.disposed) return
    this.disposed = true
    for (const context of this.contexts.values()) context.host.dispose(reason)
    this.contexts.clear()
    this.managers.clear()
  }

  async prepareProtected(request: ProtectedActionGate): Promise<ProtectedPrepareOutcome> {
    if (this.disposed)
      return refusal('DENY', 'disposed', false, 'protected coordinator is disposed')
    const decision = await this.evaluateGate(request)
    if (!decision.ok) return decision
    if (this.disposed)
      return refusal('DENY', 'disposed', false, 'protected coordinator is disposed')
    return await this.prepareAllowed(request)
  }

  async executeProtected<T>(
    prepared: PreparedProtectedAction,
    run: (binding: ProtectedBinding) => T | Promise<T>,
    refTransition?: ProtectedRefTransition,
  ): Promise<ProtectedActionOutcome<T>> {
    const context = this.contexts.get(prepared.contextKey)
    if (context === undefined || this.disposed) {
      return refusal('DENY', 'disposed', false, 'protected coordinator is disposed')
    }
    try {
      const outcome = await context.host.execute<T>({
        authorizationId: prepared.authorizationId,
        binding: prepared.binding,
        lease: prepared.lease,
        ...(prepared.refUpdates.length === 0 ? {} : { refUpdates: prepared.refUpdates }),
        ...(refTransition === undefined ? {} : { refTransition }),
        operation: run,
      })
      if (outcome.ok) {
        await context.leases.release(prepared.lease).catch(() => false)
        return { ok: true, value: outcome.value }
      }
      if (outcome.code === 'authorization-invalid') {
        // Another contender consumed this authorization; keep the lease the
        // winning execution is still holding.
        return outcome
      }
      await context.leases.release(prepared.lease).catch(() => false)
      return outcome
    } catch (error) {
      await context.leases.release(prepared.lease).catch(() => false)
      throw error
    }
  }

  async runProtected<T>(request: ProtectedActionRunRequest<T>): Promise<ProtectedActionOutcome<T>> {
    const prepared = await this.prepareProtected(request)
    if (!prepared.ok) return prepared
    return await this.executeProtected(prepared.prepared, request.run, request.refTransition)
  }

  /** Revoke an unexecuted authorization and release its lease. */
  async abandonPrepared(
    prepared: PreparedProtectedAction,
    reason = 'protected authorization abandoned',
  ): Promise<void> {
    const context = this.contexts.get(prepared.contextKey)
    if (context === undefined) return
    context.host.revoke(
      {
        workspace: prepared.binding.workspace,
        session: prepared.binding.session,
        callId: prepared.binding.callId,
        operation: prepared.binding.operation,
        operationFingerprint: prepared.binding.operationFingerprint,
      },
      reason,
    )
    await context.leases.release(prepared.lease).catch(() => false)
  }

  private async evaluateGate(
    request: ProtectedActionGate,
  ): Promise<{ readonly ok: true } | ProtectedHostRefusal> {
    if (this.disposed) {
      return refusal('DENY', 'disposed', false, 'protected coordinator is disposed')
    }
    let decision: ProtectedGateDecision
    try {
      decision = await request.gate()
    } catch (error) {
      return refusal(
        'DENY',
        'decision-unavailable',
        false,
        `the protected gate failed: ${errorText(error)}`,
      )
    }
    if (this.disposed) {
      return refusal('DENY', 'disposed', false, 'protected coordinator is disposed')
    }
    if (typeof decision !== 'object' || decision === null || typeof decision.allow !== 'boolean') {
      return refusal(
        'DENY',
        'decision-unavailable',
        false,
        'the protected gate returned no decision',
      )
    }
    if (decision.allow === true) return { ok: true }
    return refusal(
      decision.status ?? 'DENY',
      decision.code ?? 'decision-denied',
      decision.retryable ?? false,
      decision.reason.trim() === ''
        ? 'the protected decision denied the operation'
        : decision.reason,
    )
  }

  private async prepareAllowed(request: ProtectedActionGate): Promise<ProtectedPrepareOutcome> {
    const workspace = request.workspace
    if (this.disposed)
      return refusal('DENY', 'disposed', false, 'protected coordinator is disposed')
    if (request.unresolved === true) {
      return pending('unresolved-authority', 'unresolved workflow events block protected authority')
    }
    if (this.workerReady() === false) {
      return pending('worker-degraded', 'the workflows worker is degraded; retry after recovery')
    }
    const definitions = normalizeDefinitions(request.definitions)
    if (definitions.state !== 'ready' && definitions.state !== 'empty') {
      if (request.recovery !== undefined) {
        try {
          void Promise.resolve(request.recovery()).catch(() => undefined)
        } catch {
          // Recovery is retried by the next protected request.
        }
      }
      return definitions.state === 'failed'
        ? pending(
            'definitions-failed',
            `workflows definitions failed to load${definitions.error === undefined ? '' : `: ${bounded(definitions.error)}`}`,
          )
        : pending('definitions-pending', 'workflows definitions are not ready')
    }
    let auth: ProtectedHostAuth | undefined
    try {
      auth = await this.options.auth()
    } catch {
      auth = undefined
    }
    if (auth === undefined) {
      return pending('store-unreadable', 'the workflows host key is unavailable; retry later')
    }
    if (this.disposed)
      return refusal('DENY', 'disposed', false, 'protected coordinator is disposed')
    const auxiliaryWorkspaces = normalizeAuxiliaryWorkspaces(workspace, request.auxiliaryWorkspaces)
    const contextKey = coordinatorContextKey(workspace, auxiliaryWorkspaces)
    const context = this.contextFor(workspace, auth, auxiliaryWorkspaces)
    if (context === undefined) {
      return refusal('DENY', 'disposed', false, 'protected coordinator is disposed')
    }
    let acquiredLease: Awaited<ReturnType<LeaseManager['acquire']>>
    let observedState: ProtectedObservation | undefined
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let candidate: Awaited<ReturnType<LeaseManager['acquire']>>
      try {
        candidate = await context.leases.acquire()
      } catch {
        candidate = undefined
      }
      if (this.disposed) {
        if (candidate !== undefined) await context.leases.release(candidate).catch(() => false)
        return refusal('DENY', 'disposed', false, 'protected coordinator is disposed')
      }
      if (candidate === undefined) {
        const probe = await this.observeSafe(workspace, auxiliaryWorkspaces)
        return probe === undefined
          ? pending('store-unreadable', 'the protected store could not be read; retry later')
          : pending('lease-busy', 'the protected lease lock is busy; retry later')
      }
      const observed = await this.observeSafe(workspace, auxiliaryWorkspaces)
      if (this.disposed) {
        await context.leases.release(candidate).catch(() => false)
        return refusal('DENY', 'disposed', false, 'protected coordinator is disposed')
      }
      if (observed === undefined) {
        await context.leases.release(candidate).catch(() => false)
        return pending('store-unreadable', 'the protected store could not be read; retry later')
      }
      if (observed.storeRevision !== candidate.storeRevision) {
        await context.leases.release(candidate).catch(() => false)
        if (attempt === 2) {
          return pending('lease-fenced', 'the protected lease became stale; retry later')
        }
        continue
      }
      acquiredLease = candidate
      observedState = observed
      break
    }
    if (acquiredLease === undefined || observedState === undefined) {
      return pending('lease-fenced', 'the protected lease became stale; retry later')
    }
    const lease = acquiredLease
    const observation = observedState
    if (this.disposed) {
      await context.leases.release(lease).catch(() => false)
      return refusal('DENY', 'disposed', false, 'protected coordinator is disposed')
    }
    const release = async (): Promise<void> => {
      await context.leases.release(lease).catch(() => false)
    }
    if (
      request.expectedInputDigest !== undefined &&
      observation.inputDigest !== request.expectedInputDigest
    ) {
      await release()
      return pending(
        'input-changed',
        'the protected inputs changed before authorization; retry the call',
      )
    }
    const now = this.now()
    if (!Number.isFinite(now)) {
      await release()
      return refusal('DENY', 'revalidation-failed', false, 'the protected clock is unavailable')
    }
    const ttlMs = request.ttlMs ?? this.options.ttlMs ?? 30_000
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      await release()
      return refusal(
        'DENY',
        'invalid-request',
        false,
        'the protected authorization deadline is invalid',
      )
    }
    let expiresAt = now + ttlMs
    if (request.expiresAt !== undefined) {
      if (!Number.isFinite(request.expiresAt) || request.expiresAt <= now) {
        await release()
        return refusal(
          'DENY',
          'invalid-request',
          false,
          'the protected authorization deadline is not in the future',
        )
      }
      expiresAt = Math.min(expiresAt, request.expiresAt)
    }
    const scopeId = request.scopeId ?? `${request.operation}:${request.session}`
    const generation = context.projections.snapshot(workspace).generation + 1
    const boundaries: DecisionBoundaries = {
      runtimeEpoch: 1,
      workspaceGeneration: generation,
      definitionsRevision: definitions.revision,
      storeRevision: observation.storeRevision,
      changeRevision: observation.changeRevision,
      evidenceRevision: observation.evidenceRevision,
      ownerFrontier: observation.ownerFrontier,
      evaluatedThrough: observation.evaluatedThrough,
    }
    const decision: PreparedDecision = {
      scopeId,
      operation: request.operation,
      verdict: 'ALLOW',
      reason: 'the existing workflow gate allowed the protected operation',
      boundaries,
      operationFingerprint: request.operationFingerprint,
      expiresAt,
      authorizationId: `decision:${randomUUID()}`,
    }
    const applied = context.projections.applyDelta({
      workspaceId: workspace,
      runtimeEpoch: 1,
      generation,
      evaluatedThrough: observation.evaluatedThrough,
      definitionsRevision: definitions.revision,
      storeRevision: observation.storeRevision,
      definitionsState: definitions,
      decisions: [decision],
      leases: [lease],
    })
    if (!applied) {
      await release()
      return pending('decision-stale', 'the protected projection changed; retry later')
    }
    const binding: ProtectedBinding = {
      workspace,
      session: request.session,
      turn: request.turn,
      generation: request.generation ?? 0,
      callId: request.callId,
      owner: context.leases.ownerId,
      head: observation.head,
      inputDigest: observation.inputDigest,
      operation: request.operation,
      operationFingerprint: request.operationFingerprint,
    }
    const authority: ProtectedAuthority = {
      scopeId,
      boundaries,
      ...(request.approvedRefs === undefined ? {} : { approvedRefs: request.approvedRefs }),
    }
    const result = context.host.prepare({
      binding,
      lease,
      authority,
      ...(request.refUpdates === undefined ? {} : { refUpdates: request.refUpdates }),
      ...(request.canDefer === undefined ? {} : { canDefer: request.canDefer }),
      expiresAt,
    })
    if (!result.ok) {
      await release()
      return result
    }
    return {
      ok: true,
      prepared: {
        workspace,
        contextKey,
        authorizationId: result.authorizationId,
        binding,
        authority,
        refUpdates: request.refUpdates ?? [],
        lease,
        expiresAt: result.expiresAt,
      },
    }
  }

  private managerFor(workspace: string): LeaseManager {
    const existing = this.managers.get(workspace)
    if (existing !== undefined) return existing
    const leaseDirectory = this.options.leaseDirectory
      ? this.options.leaseDirectory(workspace)
      : join(workspace, '.dsh', 'workflows', 'runtime', 'lease')
    const leases = new LeaseManager(leaseDirectory, this.ownerId, {
      fence: () => this.options.storeRevision(workspace),
    })
    this.managers.set(workspace, leases)
    return leases
  }

  private contextFor(
    workspace: string,
    auth: ProtectedHostAuth,
    auxiliaryWorkspaces: readonly string[],
  ): WorkspaceContext | undefined {
    if (this.disposed) return undefined
    const contextKey = coordinatorContextKey(workspace, auxiliaryWorkspaces)
    const existing = this.contexts.get(contextKey)
    if (existing !== undefined) return existing
    const projections = new ProjectionStore()
    const leases = this.managerFor(workspace)
    const host = new ProtectedExecutionHost({
      projections,
      leases,
      auth,
      workerHealth: () => (this.workerReady() ? 'ready' : 'degraded'),
      now: this.now,
      readStore: async () => {
        const observation = await this.observeSafe(workspace, auxiliaryWorkspaces)
        if (observation === undefined) return undefined
        const body: ProtectedStoreBody = {
          workspace,
          storeRevision: observation.storeRevision,
          changeRevision: observation.changeRevision,
          evidenceRevision: observation.evidenceRevision,
          ownerFrontier: observation.ownerFrontier,
          evaluatedThrough: observation.evaluatedThrough,
          head: observation.head,
          inputDigest: observation.inputDigest,
          frontiers: [
            {
              producerId: 'workflows-host',
              producerEpoch: 1,
              sequence: observation.evaluatedThrough,
            },
          ],
          ...(observation.refs === undefined ? {} : { refs: observation.refs }),
        }
        return signProtectedStore(body, auth)
      },
    })
    const context: WorkspaceContext = { projections, leases, host }
    this.contexts.set(contextKey, context)
    return context
  }

  private async observeSafe(
    workspace: string,
    auxiliaryWorkspaces: readonly string[] = [],
  ): Promise<ProtectedObservation | undefined> {
    try {
      const observation = await this.options.observe(workspace, auxiliaryWorkspaces)
      if (observation === undefined) return undefined
      if (
        typeof observation.storeRevision !== 'string' ||
        observation.storeRevision === '' ||
        typeof observation.changeRevision !== 'string' ||
        typeof observation.evidenceRevision !== 'string' ||
        typeof observation.head !== 'string' ||
        observation.head === '' ||
        typeof observation.inputDigest !== 'string' ||
        observation.inputDigest === '' ||
        !Number.isSafeInteger(observation.ownerFrontier) ||
        observation.ownerFrontier < 0 ||
        !Number.isSafeInteger(observation.evaluatedThrough) ||
        observation.evaluatedThrough < 0
      ) {
        return undefined
      }
      return observation
    } catch {
      return undefined
    }
  }

  private workerReady(): boolean {
    if (this.options.workerHealth === undefined) return true
    try {
      return this.options.workerHealth() === 'ready'
    } catch {
      return false
    }
  }
}

function normalizeDefinitions(definitions: DefinitionsState | undefined): DefinitionsState {
  if (definitions === undefined) return { state: 'ready', revision: 'live' }
  if (definitions.revision.length === 0) return { ...definitions, revision: 'live' }
  if (definitions.state === 'idle' || definitions.state === 'loading') {
    return { state: 'loading', revision: definitions.revision }
  }
  return definitions
}
