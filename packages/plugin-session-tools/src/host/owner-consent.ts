import { SessionToolsError } from './errors.js'
import type { SessionSpawnAuthority } from './grant-authority.js'
import type { SessionToolsHost } from './session-tools.js'
import {
  OWNER_CONSENT_APPROVE_LABEL,
  OWNER_CONSENT_CAMPAIGN,
  OWNER_CONSENT_MAX_ACTIVE_CHILDREN,
  OWNER_CONSENT_MAX_SPAWNS_PER_MINUTE,
  OWNER_CONSENT_MAX_TOTAL_SPAWNS,
  OWNER_CONSENT_QUESTION_ID,
  OWNER_CONSENT_REJECT_LABEL,
  OWNER_CONSENT_TTL_MS,
  type OwnerAccessView,
  type OwnerGrantRequest,
  ROOT_SESSION_OPERATIONS,
  type SpawnOutcome,
} from './types.js'

export interface UserQuestionsAnswerItemLike {
  readonly id: string
  readonly selected: readonly string[]
  readonly custom?: string
}

export interface UserQuestionsAnswerLike {
  readonly answers: readonly UserQuestionsAnswerItemLike[]
}

export interface UserQuestionIntentLike {
  readonly kind: 'approval'
  readonly approve: string
  readonly reject: string
  readonly display: {
    readonly question: { readonly en: string; readonly [locale: string]: string }
    readonly detail: { readonly en: string; readonly [locale: string]: string }
    readonly approve: { readonly en: string; readonly [locale: string]: string }
  }
}

export interface UserQuestionLike {
  readonly id: string
  readonly question: string
  readonly detail: string
  readonly options: readonly { readonly label: string }[]
  readonly intent: UserQuestionIntentLike
}

export interface UserQuestionsRequestLike {
  readonly agent: unknown
  readonly signal?: AbortSignal
  readonly questions: readonly UserQuestionLike[]
}

export interface UserQuestionsLike {
  ask(request: UserQuestionsRequestLike): Promise<UserQuestionsAnswerLike>
}

export interface OwnerConsentServiceOptions {
  readonly authority: SessionSpawnAuthority
  readonly host: SessionToolsHost
  readonly userQuestions?: () => UserQuestionsLike | undefined
  readonly now?: () => number
}

export interface OwnerConsentSpawnInput {
  readonly nodeId?: string
  readonly workspaceId: string
  readonly agentPreset?: string
  readonly requestId?: string
}

interface LiveAgent {
  readonly agent: unknown
  readonly sessionId: string
}

interface ConsentLabels {
  readonly nodeLabel?: string
  readonly workspaceTitle?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted ?? false
}

function liveAgent(exec: unknown): LiveAgent | undefined {
  if (!isRecord(exec)) return undefined
  const agent = exec.agent
  if (!isRecord(agent) || !isRecord(agent.session) || !nonEmptyString(agent.session.id)) {
    return undefined
  }
  return { agent, sessionId: agent.session.id.trim() }
}

function callerOf(exec: unknown): string {
  if (!isRecord(exec)) {
    throw new SessionToolsError('unauthenticated', 'an authenticated caller session is required')
  }
  const agent = liveAgent(exec)
  if (agent !== undefined) {
    if (nonEmptyString(exec.sessionId) && exec.sessionId.trim() !== agent.sessionId) {
      throw new SessionToolsError(
        'unauthenticated',
        'the caller session does not match the live agent',
      )
    }
    return agent.sessionId
  }
  if (nonEmptyString(exec.sessionId)) return exec.sessionId.trim()
  throw new SessionToolsError('unauthenticated', 'an authenticated caller session is required')
}

function questionErrorCode(error: unknown): string | undefined {
  return isRecord(error) && typeof error.code === 'string' ? error.code : undefined
}

function mapQuestionError(error: unknown): SessionToolsError {
  const code = questionErrorCode(error)
  if (code === 'ASK_ABORTED' || code === 'ASK_TIMED_OUT') {
    return new SessionToolsError(
      'owner-consent-cancelled',
      'the owner consent request was cancelled',
      {
        cause: error,
      },
    )
  }
  if (code === 'DELEGATED_CALLER') {
    return new SessionToolsError(
      'grant-required',
      'delegated sessions cannot request owner consent',
      {
        cause: error,
      },
    )
  }
  return new SessionToolsError('owner-consent-unavailable', 'owner approval is unavailable', {
    cause: error,
  })
}

function isExactAllow(result: unknown): boolean {
  if (!isRecord(result) || !Array.isArray(result.answers) || result.answers.length !== 1) {
    return false
  }
  const answer = result.answers[0]
  if (!isRecord(answer)) return false
  if (answer.id !== OWNER_CONSENT_QUESTION_ID) return false
  if (
    answer.custom !== undefined &&
    (typeof answer.custom !== 'string' || answer.custom.trim() !== '')
  ) {
    return false
  }
  return (
    Array.isArray(answer.selected) &&
    answer.selected.length === 1 &&
    answer.selected[0] === OWNER_CONSENT_APPROVE_LABEL
  )
}

function ownerQuestion(target: {
  readonly nodeId: string
  readonly nodeLabel?: string
  readonly workspaceTitle?: string
  readonly workspaceId: string
}): UserQuestionLike {
  const local = target.nodeId === 'local'
  const nodeEn = local ? 'this PC' : (target.nodeLabel ?? target.nodeId)
  const nodeRu = local ? 'этот компьютер' : (target.nodeLabel ?? target.nodeId)
  const workspace = target.workspaceTitle ?? target.workspaceId
  const questionEn = `Allow this session to start new sessions in ${workspace} on ${nodeEn}?`
  const questionRu = `Разрешить этой сессии запускать новые сессии в рабочей области ${workspace} на ${nodeRu}?`
  const detailEn = `Target: ${workspace} on ${nodeEn}. Limits: 10 minutes, up to 3 total spawns, up to 2 active child sessions, up to 3 spawns per minute. The session can prompt, wait for, and stop only the sessions it spawns; descendant delegation is off.`
  const detailRu = `Цель: ${workspace} на ${nodeRu}. Лимиты: 10 минут, до 3 запусков всего, до 2 активных дочерних сессий, до 3 запусков в минуту. Сессия может отправлять запросы, ждать и останавливать только запущенные ею сессии; передача доступа дальше отключена.`
  return {
    id: OWNER_CONSENT_QUESTION_ID,
    question: questionEn,
    detail: detailEn,
    options: [{ label: OWNER_CONSENT_APPROVE_LABEL }, { label: OWNER_CONSENT_REJECT_LABEL }],
    intent: {
      kind: 'approval',
      approve: OWNER_CONSENT_APPROVE_LABEL,
      reject: OWNER_CONSENT_REJECT_LABEL,
      display: {
        question: { en: questionEn, ru: questionRu },
        detail: { en: detailEn, ru: detailRu },
        approve: { en: 'Allow access', ru: 'Разрешить доступ' },
      },
    },
  }
}

export class OwnerConsentService {
  private readonly authority: SessionSpawnAuthority
  private readonly host: SessionToolsHost
  private readonly userQuestions: (() => UserQuestionsLike | undefined) | undefined
  private readonly now: () => number
  private readonly pending = new Map<string, AbortController>()
  private readonly labels = new Map<string, ConsentLabels>()
  private disposed = false

  constructor(options: OwnerConsentServiceOptions) {
    this.authority = options.authority
    this.host = options.host
    this.userQuestions = options.userQuestions
    this.now = options.now ?? Date.now
  }

  private spawnInput(input: OwnerConsentSpawnInput): {
    readonly nodeId?: string
    readonly workspaceId: string
    readonly agentPreset?: string
    readonly requestId?: string
  } {
    return {
      ...(input.nodeId === undefined ? {} : { nodeId: input.nodeId }),
      workspaceId: input.workspaceId,
      ...(input.agentPreset === undefined ? {} : { agentPreset: input.agentPreset }),
      ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
    }
  }

  async spawnFromTool(exec: unknown, input: OwnerConsentSpawnInput): Promise<SpawnOutcome> {
    if (this.disposed) {
      throw new SessionToolsError('owner-consent-unavailable', 'owner consent is no longer active')
    }
    const caller = callerOf(exec)
    const signal = isRecord(exec) && exec.signal instanceof AbortSignal ? exec.signal : undefined
    if (this.authority.hasActiveGrant(caller)) {
      return await this.host.spawn(caller, this.spawnInput(input), signal)
    }
    if (this.authority.isManagedChild(caller)) {
      throw new SessionToolsError(
        'grant-required',
        'managed child sessions cannot request owner consent',
      )
    }
    const live = liveAgent(exec)
    if (live === undefined || live.sessionId !== caller) {
      throw new SessionToolsError(
        'owner-consent-unavailable',
        'a live calling agent is required for owner consent',
      )
    }
    if (isAborted(signal)) {
      throw new SessionToolsError(
        'owner-consent-cancelled',
        'the owner consent request was cancelled',
      )
    }
    if (this.pending.has(caller)) {
      throw new SessionToolsError(
        'owner-consent-pending',
        'another owner consent request is already pending for this session',
      )
    }
    const controller = new AbortController()
    this.pending.set(caller, controller)
    try {
      const target = await this.host.resolveConsentTarget({
        ...(input.nodeId === undefined ? {} : { nodeId: input.nodeId }),
        workspaceId: input.workspaceId,
      })
      await this.revalidateConsentEligible(caller, controller, signal)
      const questions = this.userQuestions?.()
      if (questions === undefined || typeof questions.ask !== 'function') {
        throw new SessionToolsError(
          'owner-consent-unavailable',
          'no human approval service is available',
        )
      }
      if (this.authority.getActiveGrant(caller) !== undefined) {
        this.assertRequestLive(caller, controller, signal)
        return await this.host.spawn(caller, this.spawnInput(input), signal)
      }
      this.assertRequestLive(caller, controller, signal)
      this.assertSyncConsentEligible(caller)
      let result: UserQuestionsAnswerLike
      try {
        result = await questions.ask({
          agent: live.agent,
          signal: linkedSignal(signal, controller.signal),
          questions: [ownerQuestion(target)],
        })
      } catch (error) {
        if (controller.signal.aborted || this.disposed || isAborted(signal)) {
          throw new SessionToolsError(
            'owner-consent-cancelled',
            'the owner consent request was cancelled',
            { cause: error },
          )
        }
        throw mapQuestionError(error)
      }
      this.assertRequestLive(caller, controller, signal)
      if (!isExactAllow(result)) {
        throw new SessionToolsError('owner-consent-denied', 'the owner did not allow spawn access')
      }
      await this.revalidateConsentEligible(caller, controller, signal)
      this.assertRequestLive(caller, controller, signal)
      this.assertSyncConsentEligible(caller)
      if (this.authority.getActiveGrant(caller) !== undefined) {
        return await this.host.spawn(caller, this.spawnInput(input), signal)
      }
      this.assertRequestLive(caller, controller, signal)
      this.assertSyncConsentEligible(caller)
      const grant: OwnerGrantRequest = {
        sessionId: caller,
        operations: [...ROOT_SESSION_OPERATIONS],
        allowedNodeIds: [target.nodeId],
        allowedWorkspaceIds: [target.workspaceId],
        maxActiveChildren: OWNER_CONSENT_MAX_ACTIVE_CHILDREN,
        maxTotalSpawns: OWNER_CONSENT_MAX_TOTAL_SPAWNS,
        maxSpawnsPerMinute: OWNER_CONSENT_MAX_SPAWNS_PER_MINUTE,
        remainingDepth: 0,
        expiresAt: this.now() + OWNER_CONSENT_TTL_MS,
        campaign: OWNER_CONSENT_CAMPAIGN,
      }
      this.authority.grant(grant)
      this.labels.set(caller, {
        ...(target.nodeLabel === undefined ? {} : { nodeLabel: target.nodeLabel }),
        ...(target.workspaceTitle === undefined ? {} : { workspaceTitle: target.workspaceTitle }),
      })
      return await this.host.spawn(caller, this.spawnInput(input), signal)
    } finally {
      if (this.pending.get(caller) === controller) this.pending.delete(caller)
    }
  }

  private assertSyncConsentEligible(caller: string): void {
    if (this.disposed) {
      throw new SessionToolsError('owner-consent-unavailable', 'owner consent is no longer active')
    }
    if (this.authority.isManagedChild(caller)) {
      throw new SessionToolsError(
        'grant-required',
        'managed child sessions cannot request owner consent',
      )
    }
    const provenanceError = this.authority.managedChildStateError()
    if (provenanceError !== undefined) {
      throw new SessionToolsError(
        'owner-consent-unavailable',
        `owner consent is disabled because child provenance is unavailable (${provenanceError})`,
      )
    }
  }

  private assertRequestLive(
    caller: string,
    controller: AbortController,
    signal: AbortSignal | undefined,
  ): void {
    if (
      this.disposed ||
      controller.signal.aborted ||
      isAborted(signal) ||
      this.pending.get(caller) !== controller
    ) {
      throw new SessionToolsError(
        'owner-consent-cancelled',
        'the owner consent request was cancelled',
      )
    }
  }

  private async revalidateConsentEligible(
    caller: string,
    controller: AbortController,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    this.assertSyncConsentEligible(caller)
    const binding = await this.host.sessionBinding(caller)
    this.assertRequestLive(caller, controller, signal)
    this.assertSyncConsentEligible(caller)
    if (binding === undefined) {
      throw new SessionToolsError(
        'owner-consent-unavailable',
        'the calling session could not be verified for owner consent',
      )
    }
    if (binding.origin === 'subagent' || (binding.delegationDepth ?? 0) > 0) {
      throw new SessionToolsError(
        'grant-required',
        'subagent sessions cannot request owner consent',
      )
    }
  }

  view(sessionId: string): OwnerAccessView | null {
    if (this.disposed) return null
    const grant = this.authority.getActiveGrant(sessionId)
    if (
      grant === undefined ||
      grant.source !== 'owner' ||
      grant.campaign !== OWNER_CONSENT_CAMPAIGN
    ) {
      return null
    }
    const labels = this.labels.get(sessionId)
    const spawnedSessions = this.authority
      .lineageChildren(grant.sessionId)
      .filter((record) => record.campaign === OWNER_CONSENT_CAMPAIGN)
      .map((record) => ({
        sessionId: record.sessionId,
        nodeId: record.nodeId,
        workspaceId: record.workspaceId,
        createdAt: record.createdAt,
      }))
    return {
      sessionId: grant.sessionId,
      expiresAt: grant.expiresAt,
      remainingMs: Math.max(0, grant.expiresAt - this.authority.nowMs()),
      totalSpawns: grant.totalSpawns,
      reservedSpawns: grant.reservedSpawns,
      maxTotalSpawns: grant.maxTotalSpawns,
      maxActiveChildren: grant.maxActiveChildren,
      allowedNodeIds: [...grant.allowedNodeIds],
      allowedWorkspaceIds: [...grant.allowedWorkspaceIds],
      remainingDepth: grant.remainingDepth,
      ...(labels?.nodeLabel === undefined ? {} : { nodeLabel: labels.nodeLabel }),
      ...(labels?.workspaceTitle === undefined ? {} : { workspaceTitle: labels.workspaceTitle }),
      spawnedSessions,
    }
  }

  revoke(sessionId: string): boolean {
    if (this.disposed) return false
    const grant = this.authority.getActiveGrant(sessionId)
    if (
      grant === undefined ||
      grant.source !== 'owner' ||
      grant.campaign !== OWNER_CONSENT_CAMPAIGN
    ) {
      return false
    }
    const revoked = this.authority.revoke(sessionId)
    if (revoked) this.labels.delete(sessionId)
    return revoked
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const controller of this.pending.values()) controller.abort()
    this.pending.clear()
    this.labels.clear()
  }
}

function linkedSignal(signal: AbortSignal | undefined, internal: AbortSignal): AbortSignal {
  if (signal === undefined) return internal
  const linked = new AbortController()
  const abort = (): void => linked.abort()
  if (signal.aborted || internal.aborted) linked.abort()
  else {
    signal.addEventListener('abort', abort, { once: true })
    internal.addEventListener('abort', abort, { once: true })
  }
  return linked.signal
}
