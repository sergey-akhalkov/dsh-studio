import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import {
  type Board,
  type DecisionRecord,
  deliveryKey,
  type ManagerRecord,
  type TopicRecord,
} from './board.js'
import type { CoordinatorConfig } from './config.js'
import { deliverNotice, deliveryNoticeId, questionNoticeId } from './notices.js'
import { type CoordinatorScope, installCoordinatorScope } from './scope.js'
import { coordinatorTitle } from './session-lookup.js'

/**
 * Coordinator lifecycle over the durable board: root-only escalation, manager
 * selection and rotation, autonomous decisions, lease updates, and fallback.
 * All agent and storage access is injected so the Host wires the real services
 * while tests drive the same rules with fakes.
 */

/** The Session facts the coordinator reads. */
interface HostNoticeLike {
  readonly id?: unknown
  readonly source?: {
    readonly kind?: unknown
    readonly summary?: unknown
  }
}

export interface HostSessionLike {
  readonly id: string
  readonly header?: {
    readonly parentSession?: string
    readonly origin?: string
  }
  /** The messages the Session already accepted; a real Session exposes `deriveMessages`. */
  deriveMessages?(): readonly HostNoticeLike[]
}

/** The accessible pending inbox queues of a live Agent. */
export interface HostInboxLike {
  readonly nextStep?: readonly HostNoticeLike[]
  readonly nextTurn?: readonly HostNoticeLike[]
}

/** The Agent members the coordinator drives. */
export interface HostAgentLike {
  readonly session: HostSessionLike
  readonly status: 'idle' | 'running'
  /** The Agent's own scope, when the Host exposes it to a resumed Session. */
  readonly ctx?: CoordinatorScope
  /** Pending input accepted into the Agent but not yet in its Session log. */
  readonly inbox?: HostInboxLike
  followup(message: UserMessage): unknown
  inject(message: UserMessage): unknown
}

/** The agents service the coordinator needs. */
export interface AgentServiceLike {
  get(sessionId: string): HostAgentLike | undefined
  list(): readonly HostAgentLike[]
  turnBoundaryOf(session: HostSessionLike): { readonly lastTurn: number }
  create(options: {
    readonly sessionId: string
    readonly meta?: { readonly cwd?: string }
    readonly agentOptions?: AgentRouteOptions
    readonly setup?: (scope: CoordinatorScope) => void
  }): Promise<{ readonly agent: HostAgentLike }>
  resume(options: {
    readonly resumeSessionId: string
    readonly agentOptions?: AgentRouteOptions
    readonly setup?: (scope: CoordinatorScope) => void
  }): Promise<{ readonly agent: HostAgentLike }>
}

/** The subagent registry's root resolution. */
export interface SubagentServiceLike {
  rootOf(caller: HostAgentLike): HostAgentLike
}

/** The working-directory service. */
export interface WorkingDirectoryLike {
  get(session: HostSessionLike): string
}

/** The durable workspace registry members the coordinator reads. */
export interface WorkspaceRegistryLike {
  readonly archivedSessionIds?: readonly string[]
  pinSession(sessionId: string): Promise<void>
}

/** The title service's rename. */
export interface SessionTitleLike {
  rename(session: HostSessionLike, title: string): unknown
}

/** The token meter's context pressure reading. */
export interface TokenMeterLike {
  contextPressure(session: HostSessionLike): {
    readonly pressureTokens: number
    readonly contextWindow: number
  }
}

/** The route a new coordinator falls back to until its Session records a choice. */
export interface AgentRouteOptions {
  readonly provider?: string
  readonly model?: string
  readonly reasoningEffort?: string
}

/** The Host's default model selection. */
export interface AgentDefaultModelLike {
  currentSelection(): {
    readonly provider: string
    readonly model: string
    readonly reasoningEffort?: string
  }
}

export interface CoordinatorDeps {
  readonly board: Board
  readonly config: CoordinatorConfig
  readonly agents: AgentServiceLike
  readonly subagents: SubagentServiceLike
  readonly workingDirectory: WorkingDirectoryLike
  readonly workspaceRegistry: WorkspaceRegistryLike
  readonly sessionTitle: SessionTitleLike
  readonly tokenMeter: TokenMeterLike
  readonly agentDefaultModel: AgentDefaultModelLike
  readonly now: () => number
  readonly log?: (message: string) => void
}

export interface EscalationInput {
  readonly question: string
  readonly resource?: string
}

export interface EscalationOutcome {
  readonly kind: 'declined' | 'no-peers' | 'escalated' | 'unavailable'
  readonly text: string
  readonly topicId?: string
  readonly coordinator?: string
}

export interface DecisionInput {
  readonly topicId: string
  readonly holder?: string
  readonly outcome?: string
}

export interface DecisionOutcome {
  readonly settled: boolean
  readonly text: string
}

/** Every published outcome carries the authority boundary with it. */
export const AUTHORITY_LINE =
  'Coordination decisions are advisory and never authorize a destructive action; that approval remains with the acting Session.'

/** Most live roots one topic fan-out lists in a notice. */
const MAX_NOTICE_ROOTS = 20

/** Generic refusal for a decision caller without live coordinator authority. */
const DECISION_REFUSAL = 'Only the current coordinator can publish a decision.'

/** Neutral acknowledgement when authority ends after a decision was processed. */
const DECISION_PROCESSED = 'The decision request was processed; live board details are unavailable.'

/** Bound a model-facing string. */
function bound(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A required, bounded, non-empty tool string. */
function requireText(value: unknown, name: string, max = 2000): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`coordinator: ${name} must be a non-empty string`)
  }
  if (value.length > max) throw new Error(`coordinator: ${name} is limited to ${max} characters`)
  return value.trim()
}

/** An optional, bounded, non-empty tool string. */
function optionalText(value: unknown, name: string, max = 2000): string | undefined {
  if (value === undefined) return undefined
  return requireText(value, name, max)
}

/** The display label of a workspace directory. */
export function workspaceLabel(workspace: string): string {
  const label = basename(workspace)
  return label === '' ? workspace : label
}

/**
 * A coordinator could not be created or resumed. Only this failure means the
 * manager is unavailable; a storage write error keeps its own meaning.
 */
class ManagerUnavailableError extends Error {}

interface ManagerSelection {
  readonly manager: ManagerRecord
  readonly agent: HostAgentLike
}

export class Coordinator {
  readonly #deps: CoordinatorDeps
  readonly #locks = new Map<string, Promise<unknown>>()
  readonly #scoped = new WeakSet<object>()

  constructor(deps: CoordinatorDeps) {
    this.#deps = deps
  }

  /** Current coordinator Session IDs across this Host. */
  currentManagerIds(): string[] {
    return this.#deps.board.currentManagerIds()
  }

  /** Whether one Session is a current coordinator. */
  isCoordinator(sessionId: string | undefined): boolean {
    if (sessionId === undefined) return false
    return this.#deps.board.managerOf(sessionId)?.status === 'current'
  }

  /** Serialize one operation per key: a workspace, or one topic+recipient delivery. */
  #withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#locks.get(key) ?? Promise.resolve()
    const next = previous.then(task, task)
    const settled = next.then(
      () => undefined,
      () => undefined,
    )
    this.#locks.set(key, settled)
    // Delivery keys are per topic and recipient, so a settled tail is dropped
    // instead of keeping one entry for every message ever sent.
    void settled.then(() => {
      if (this.#locks.get(key) === settled) this.#locks.delete(key)
    })
    return next
  }

  #log(message: string): void {
    this.#deps.log?.(message)
  }

  #archived(sessionId: string): boolean {
    return this.#deps.workspaceRegistry.archivedSessionIds?.includes(sessionId) === true
  }

  /** A Session that owns a board generation, current or retired. */
  #isManager(sessionId: string): boolean {
    return this.#deps.board.managerOf(sessionId) !== undefined
  }

  /** Whether one Session is a parentless root rather than a subagent. */
  #isRoot(session: HostSessionLike): boolean {
    return session.header?.parentSession === undefined && session.header?.origin !== 'subagent'
  }

  /** The live root Sessions sharing one workspace in this Host. */
  #liveRoots(workspace: string): HostAgentLike[] {
    const roots: HostAgentLike[] = []
    for (const agent of this.#deps.agents.list()) {
      if (!this.#isRoot(agent.session)) continue
      let directory: string
      try {
        directory = this.#deps.workingDirectory.get(agent.session)
      } catch {
        continue
      }
      if (directory === workspace) roots.push(agent)
    }
    return roots
  }

  /** The workspace of the calling root. */
  #workspaceOf(session: HostSessionLike): string {
    const workspace = this.#deps.workingDirectory.get(session)
    if (typeof workspace !== 'string' || workspace === '') {
      throw new Error('coordinator: the calling Session has no workspace')
    }
    return workspace
  }

  /** The setup callback that installs the coordinator prompt and guard once per Agent scope. */
  #scopeFor(
    workspace: string,
    number: number,
    sessionId: string,
  ): (scope: CoordinatorScope) => void {
    const label = workspaceLabel(workspace)
    return (scope) => {
      if (this.#scoped.has(scope)) return
      this.#scoped.add(scope)
      installCoordinatorScope(scope, {
        workspace,
        workspaceLabel: label,
        number,
        boardText: () => this.#boardTextFor(workspace, sessionId) ?? '',
      })
    }
  }

  /** Put the coordinator role on an Agent the plugin did not create this time. */
  #installScope(manager: ManagerRecord, agent: HostAgentLike): void {
    if (agent.ctx === undefined) return
    this.#scopeFor(manager.workspace, manager.number, manager.sessionId)(agent.ctx)
  }

  /** The live agent allowed to read the workspace board, when this Session is its current manager. */
  #authorizedCoordinator(workspace: string, sessionId: string): HostAgentLike | undefined {
    const manager = this.#deps.board.currentManager(workspace)
    if (manager === undefined || manager.sessionId !== sessionId) return undefined
    const agent = this.#deps.agents.get(sessionId)
    if (agent === undefined || agent.session.id !== sessionId) return undefined
    return this.#inWorkspace(agent, workspace) ? agent : undefined
  }

  /** The live board for the authorized current coordinator, or nothing for anyone else. */
  #boardTextFor(workspace: string, sessionId: string): string | undefined {
    if (this.#authorizedCoordinator(workspace, sessionId) === undefined) return undefined
    return this.#deps.board.render(workspace)
  }

  /**
   * Compose the coordinator role on an Agent that appeared outside this
   * plugin's create/resume calls: a saved manager resumed by ordinary chat, or
   * a manager already live when the plugin loads. Any other Session receives a
   * recorded outcome it missed while its Agent was away.
   */
  async adopt(agent: HostAgentLike): Promise<void> {
    const manager = this.#deps.board.managerOf(agent.session.id)
    if (manager !== undefined) {
      if (manager.status === 'current') this.#installScope(manager, agent)
      return
    }
    await this.#deliverPending(agent)
  }

  /** Deliver this Session's durable pending outcomes once, oldest first. */
  async #deliverPending(agent: HostAgentLike): Promise<void> {
    const sessionId = agent.session.id
    const live = this.#deps.agents.get(sessionId)
    if (live === undefined || live.session.id !== sessionId) return
    let workspace: string
    try {
      workspace = this.#deps.workingDirectory.get(live.session)
    } catch {
      return
    }
    for (const record of this.#deps.board.pendingDeliveries(sessionId)) {
      if (record.workspace !== workspace) continue
      try {
        await this.#deliverOne(record.topicId, sessionId)
      } catch (error) {
        this.#log(
          `coordinator: the outcome of ${record.topicId} could not be delivered to ${sessionId} (${error instanceof Error ? error.message : String(error)})`,
        )
      }
    }
  }

  /**
   * Whether the recipient's Session already accepted this notice. A retry
   * after a failed `deliveredAt` write must not send the same durable outcome
   * twice, and the per-topic notice identity is stable across retries.
   */
  #noticeMatching(agent: HostAgentLike, matches: (message: HostNoticeLike) => boolean): boolean {
    try {
      if (agent.session.deriveMessages?.().some(matches) === true) return true
    } catch {
      // An unreadable Session log still leaves the inbox queues to check.
    }
    try {
      const inbox = agent.inbox
      return inbox?.nextStep?.some(matches) === true || inbox?.nextTurn?.some(matches) === true
    } catch {
      return false
    }
  }

  #noticeConsumed(agent: HostAgentLike, noticeId: string): boolean {
    return this.#noticeMatching(agent, (message) => message.id === noticeId)
  }

  /** Match both the stable ID and the coordinator summary used by legacy random-ID questions. */
  #questionConsumed(agent: HostAgentLike, topicId: string, noticeId: string): boolean {
    const summary = `Coordination topic ${topicId}`
    return this.#noticeMatching(
      agent,
      (message) =>
        message.id === noticeId ||
        (message.source?.kind === 'coordinator' && message.source.summary === summary),
    )
  }

  /**
   * Send one pending delivery under its own lock, re-reading the pending state
   * so a concurrent adoption cannot deliver the same outcome twice, and mark it
   * delivered only after the agent accepted the message. A retry after the send
   * was accepted but its marker was not persisted completes the marker from the
   * Session log instead of resending.
   */
  async #deliverOne(topicId: string, sessionId: string): Promise<boolean> {
    return this.#withLock(`delivery:${deliveryKey(topicId, sessionId)}`, async () => {
      const record = this.#deps.board.delivery(topicId, sessionId)
      if (record === undefined || record.deliveredAt !== undefined) return false
      const topic = this.#deps.board.topic(topicId)
      if (topic === undefined || topic.status !== 'closed') return false
      const recipient = this.#deps.agents.get(sessionId)
      if (
        recipient === undefined ||
        recipient.session.id !== sessionId ||
        !this.#inWorkspace(recipient, topic.workspace)
      ) {
        return false
      }
      const consumed = this.#noticeConsumed(recipient, deliveryNoticeId(topicId, sessionId))
      if (!consumed && !(await this.#sendOutcome(topic, recipient))) return false
      await this.#deps.board.putDelivery({ ...record, deliveredAt: this.#deps.now() })
      return true
    })
  }

  /**
   * The default model route, read live: a coordinator is an ordinary Session
   * and needs the same fallback selection the stock new-Session path passes.
   */
  #agentRoute(): AgentRouteOptions {
    const selection = (): {
      readonly provider: string
      readonly model: string
      readonly reasoningEffort?: string
    } => this.#deps.agentDefaultModel.currentSelection()
    return {
      get provider() {
        return selection().provider
      },
      get model() {
        return selection().model
      },
      get reasoningEffort() {
        return selection().reasoningEffort
      },
    }
  }

  /** Context pressure as a ratio, when the meter can read the Session. */
  #pressureRatio(session: HostSessionLike): number | undefined {
    try {
      const reading = this.#deps.tokenMeter.contextPressure(session)
      if (reading.contextWindow <= 0) return undefined
      return reading.pressureTokens / reading.contextWindow
    } catch {
      return undefined
    }
  }

  #turns(agent: HostAgentLike): number {
    try {
      return this.#deps.agents.turnBoundaryOf(agent.session).lastTurn
    } catch {
      return 0
    }
  }

  /** No coordinated root of the current generation is live. */
  #generationTurnedOver(manager: ManagerRecord): boolean {
    if (manager.roots.length === 0) return false
    return !manager.roots.some((sessionId) => this.#deps.agents.get(sessionId) !== undefined)
  }

  /** The hard pressure or consecutive-failure trigger. */
  #immediateDue(manager: ManagerRecord, agent: HostAgentLike): boolean {
    if (manager.failures >= this.#deps.config.consecutiveFailures) return true
    const pressure = this.#pressureRatio(agent.session)
    return pressure !== undefined && pressure >= this.#deps.config.immediatePressurePercent / 100
  }

  /** The quiet pressure, turn, idle, or generation-turnover trigger. */
  #quietDue(manager: ManagerRecord, agent: HostAgentLike): boolean {
    const pressure = this.#pressureRatio(agent.session)
    if (pressure !== undefined && pressure >= this.#deps.config.quietPressurePercent / 100) {
      return true
    }
    if (this.#turns(agent) >= this.#deps.config.quietTurns) return true
    if (this.#deps.now() - manager.lastActivityAt >= this.#deps.config.idleMinutes * 60_000) {
      return true
    }
    return this.#generationTurnedOver(manager)
  }

  /** Create one fresh manager generation with the next coordinator number. */
  async #createManager(
    workspace: string,
    inheritedRoots: readonly string[] = [],
  ): Promise<ManagerSelection> {
    const number = (this.#deps.board.managersFor(workspace).at(-1)?.number ?? 0) + 1
    const sessionId = `session-${randomUUID()}`
    let agent: HostAgentLike
    try {
      const handle = await this.#deps.agents.create({
        sessionId,
        meta: { cwd: workspace },
        agentOptions: this.#agentRoute(),
        setup: this.#scopeFor(workspace, number, sessionId),
      })
      agent = handle.agent
    } catch (error) {
      throw new ManagerUnavailableError(
        `coordinator: the workspace coordinator could not be created (${error instanceof Error ? error.message : String(error)})`,
      )
    }
    if (!this.#inWorkspace(agent, workspace)) {
      throw new ManagerUnavailableError(
        `coordinator: the workspace coordinator was created outside ${workspace}`,
      )
    }
    const label = workspaceLabel(workspace)
    try {
      this.#deps.sessionTitle.rename(agent.session, coordinatorTitle(label, number))
    } catch (error) {
      this.#log(
        `coordinator: the title of ${sessionId} could not be set (${error instanceof Error ? error.message : String(error)})`,
      )
    }
    try {
      await this.#deps.workspaceRegistry.pinSession(sessionId)
    } catch (error) {
      this.#log(
        `coordinator: ${sessionId} could not be pinned (${error instanceof Error ? error.message : String(error)})`,
      )
    }
    const openedAt = this.#deps.now()
    const manager: ManagerRecord = {
      sessionId,
      workspace,
      number,
      status: 'current',
      roots: [...new Set(inheritedRoots)],
      generation: number,
      openedAt,
      lastActivityAt: openedAt,
      failures: 0,
      rotationPending: false,
    }
    await this.#deps.board.putManager(manager)
    return { manager, agent }
  }

  /** Retire one generation and create its successor; the board is the handover. */
  async #succeed(manager: ManagerRecord, handover: boolean): Promise<ManagerSelection> {
    // A successor inherits the roots of the topics still open at the turnover,
    // so the generation-turnover trigger keeps working for the new generation.
    const inheritedRoots = this.#deps.board
      .openTopics(manager.workspace)
      .flatMap((topic) => topic.participants)
    const successor = await this.#createManager(manager.workspace, inheritedRoots)
    await this.#deps.board.putManager({ ...manager, status: 'retired' })
    if (handover) {
      const agent = this.#authorizedCoordinator(manager.workspace, successor.manager.sessionId)
      if (agent !== undefined) {
        await deliverNotice(
          agent,
          `You are taking over as coordinator #${successor.manager.number} for ${workspaceLabel(manager.workspace)}. The predecessor's transcript is not copied; this durable board is your state.\n${this.#deps.board.render(manager.workspace)}`,
          'Coordinator handover',
        )
      }
    }
    return successor
  }

  /** Select, resume, or create the manager for one eligible escalation. */
  async #selectManagerLocked(workspace: string): Promise<ManagerSelection> {
    let manager = this.#deps.board.currentManager(workspace)
    if (manager !== undefined && this.#archived(manager.sessionId)) {
      await this.#deps.board.putManager({ ...manager, status: 'retired' })
      this.#log(
        `coordinator: ${manager.sessionId} was archived by the user; a successor takes over`,
      )
      manager = undefined
    }
    if (manager !== undefined) {
      let agent = this.#deps.agents.get(manager.sessionId)
      if (agent === undefined) {
        try {
          const handle = await this.#deps.agents.resume({
            resumeSessionId: manager.sessionId,
            agentOptions: this.#agentRoute(),
            setup: this.#scopeFor(workspace, manager.number, manager.sessionId),
          })
          agent = handle.agent
        } catch (error) {
          this.#log(
            `coordinator: ${manager.sessionId} could not resume (${error instanceof Error ? error.message : String(error)})`,
          )
          await this.#closeOpenTopics(manager, 'unavailable')
          await this.#deps.board.putManager({ ...manager, status: 'retired' })
          return await this.#createManager(workspace)
        }
      }
      if (!this.#inWorkspace(agent, workspace)) {
        this.#log(
          `coordinator: ${manager.sessionId} is outside the workspace; a successor takes over`,
        )
        await this.#closeOpenTopics(manager, 'unavailable')
        await this.#deps.board.putManager({ ...manager, status: 'retired' })
        return await this.#createManager(workspace)
      }
      this.#installScope(manager, agent)
      // A manager resumed by ordinary chat still gets its role and guard, and
      // its pressure, turn, idle, and turnover thresholds are re-applied here.
      const immediate = this.#immediateDue(manager, agent)
      const quiet = immediate || manager.rotationPending || this.#quietDue(manager, agent)
      const open = this.#deps.board.openTopics(workspace).length
      if (immediate || (quiet && open === 0)) return await this.#succeed(manager, open > 0)
      if (quiet && !manager.rotationPending) {
        manager = { ...manager, rotationPending: true }
        await this.#deps.board.putManager(manager)
      }
      return { manager, agent }
    }
    return await this.#createManager(workspace)
  }

  /** Record one root's claim on a disputed resource. */
  async #recordClaim(workspace: string, resource: string, asker: string): Promise<void> {
    const at = this.#deps.now()
    const existing = this.#deps.board.claim(workspace, resource)
    if (existing === undefined) {
      await this.#deps.board.putClaim({
        workspace,
        resource,
        claims: [{ root: asker, at }],
        state: 'unassigned',
      })
      return
    }
    if (existing.claims.some((entry) => entry.root === asker)) return
    await this.#deps.board.putClaim({
      ...existing,
      claims: [...existing.claims, { root: asker, at }],
    })
  }

  /** Whether one live Agent is still in the topic's workspace. */
  #inWorkspace(agent: HostAgentLike, workspace: string): boolean {
    try {
      return this.#deps.workingDirectory.get(agent.session) === workspace
    } catch {
      return false
    }
  }

  /** Send one settled topic's outcome to one Agent; false means it was not accepted. */
  #sendOutcome(topic: TopicRecord, agent: HostAgentLike): Promise<boolean> {
    const fallback = topic.decidedBy === 'fallback'
    return deliverNotice(
      agent,
      `Coordination topic ${topic.id} was settled${fallback ? ' by fallback' : ''}: ${topic.outcome ?? ''}\n${AUTHORITY_LINE}`,
      fallback ? 'Coordination fallback outcome' : 'Coordination decision',
      deliveryNoticeId(topic.id, agent.session.id),
      { idle: agent.session.id === topic.asker ? 'followup' : 'skip' },
    )
  }

  /**
   * Send the question to one live coordinator. The per-generation notice ID
   * makes retries idempotent after an interrupted publication or restart.
   */
  #sendQuestion(topic: TopicRecord, agent: HostAgentLike): Promise<boolean> {
    const id = questionNoticeId(topic.id, agent.session.id)
    if (this.#questionConsumed(agent, topic.id, id)) return Promise.resolve(true)
    return deliverNotice(
      agent,
      `New coordination topic ${topic.id} from ${topic.asker}${
        topic.resource === undefined ? '' : ` about ${topic.resource}`
      }: ${bound(topic.question, 1200)}\nPublish one outcome with the coordinator tool: action \`decide\`, topicId \`${topic.id}\`.`,
      `Coordination topic ${topic.id}`,
      id,
    )
  }

  /** Deliver the closed topic's durable pending outcomes to its live roots. */
  async #deliverOutcomes(topic: TopicRecord): Promise<void> {
    let delivered = 0
    for (const sessionId of topic.participants) {
      if (delivered >= MAX_NOTICE_ROOTS) break
      if (this.#isManager(sessionId)) continue
      try {
        if (await this.#deliverOne(topic.id, sessionId)) delivered += 1
      } catch (error) {
        // One recipient's failed sent or delivery marker never stops the others;
        // its pending delivery stays durable for a later retry.
        this.#log(
          `coordinator: the outcome of ${topic.id} could not be delivered to ${sessionId} (${error instanceof Error ? error.message : String(error)})`,
        )
      }
    }
  }

  /**
   * Escalate one coordination question from a live root. A lone root or a
   * subagent never creates a manager or topic.
   */
  async escalate(caller: HostAgentLike, input: EscalationInput): Promise<EscalationOutcome> {
    if (this.#deps.board.managerOf(caller.session.id) !== undefined) {
      return {
        kind: 'declined',
        text: 'The workspace coordinator does not escalate coordination questions.',
      }
    }
    let root: HostAgentLike
    try {
      root = this.#deps.subagents.rootOf(caller)
    } catch {
      root = caller
    }
    if (root !== caller || !this.#isRoot(caller.session)) {
      return {
        kind: 'declined',
        text: 'Coordination questions come from root Sessions only. Report this question to your root.',
      }
    }
    const workspace = this.#workspaceOf(caller.session)
    const peers = this.#liveRoots(workspace).filter(
      (agent) =>
        agent.session.id !== caller.session.id &&
        !this.#isManager(agent.session.id) &&
        agent.status === 'running',
    )
    if (peers.length === 0) return { kind: 'no-peers', text: 'no peers' }
    const question = requireText(input.question, 'question')
    const resource = optionalText(input.resource, 'resource', 300)
    const answerDeadline = this.#deps.config.answerMinutes * 60_000
    // Selection, publication, and dispatch are one serialized block: two
    // simultaneous first escalations share one manager and keep both claims,
    // and no escalation can sweep a question that has not been dispatched yet.
    return await this.#withLock(workspace, async (): Promise<EscalationOutcome> => {
      let current: ManagerSelection | undefined
      try {
        current = await this.#selectManagerLocked(workspace)
      } catch (error) {
        // Only a failed create/resume settles the question unavailable. A
        // storage error is not manager unavailability and must surface.
        if (!(error instanceof ManagerUnavailableError)) throw error
        // The question is still recorded and settled when no coordinator can
        // be created, so the asker learns the outcome instead of losing it.
        this.#log(`coordinator: the workspace coordinator could not be created (${error.message})`)
      }
      const openedAt = this.#deps.now()
      const participants = [caller.session.id, ...peers.map((peer) => peer.session.id)].filter(
        (sessionId, index, all) => all.indexOf(sessionId) === index,
      )
      const topic: TopicRecord = {
        id: `topic-${randomUUID()}`,
        workspace,
        asker: caller.session.id,
        question,
        ...(resource === undefined ? {} : { resource }),
        participants,
        openedAt,
        status: 'open',
      }
      // The topic is the recoverable escalation record: it is durable before
      // the claim, generation roots, and question message it implies, so an
      // interrupted publication is finished from the topic on the next
      // evaluation and never leaves a lease or generation member without one.
      await this.#deps.board.putTopic(topic)
      if (resource !== undefined) await this.#recordClaim(workspace, resource, caller.session.id)
      if (current !== undefined) {
        await this.#deps.board.putManager({
          ...current.manager,
          roots: [...new Set([...current.manager.roots, ...participants])],
          lastActivityAt: openedAt,
        })
      }
      await this.#deps.board.putMessage({
        id: `message-${randomUUID()}`,
        topicId: topic.id,
        workspace,
        author: caller.session.id,
        kind: 'question',
        text: question,
        at: openedAt,
      })
      if (current === undefined) {
        await this.#closeTopicLocked(topic.id, { kind: 'fallback', reason: 'unavailable' })
        return this.#unavailableOutcome(topic)
      }
      while (current !== undefined) {
        const live = this.#authorizedCoordinator(topic.workspace, current.manager.sessionId)
        if (live !== undefined) {
          const fresh = this.#deps.board.topic(topic.id)
          if (
            fresh === undefined ||
            fresh.status !== 'open' ||
            this.#deps.board.decisionFor(fresh.id) !== undefined ||
            this.#deps.now() - fresh.openedAt >= answerDeadline
          ) {
            if (fresh?.status === 'open') {
              await this.#closeTopicLocked(fresh.id, { kind: 'fallback', reason: 'unavailable' })
            }
            return this.#unavailableOutcome(topic)
          }
          const accepted = await this.#sendQuestion(topic, live)
          if (!accepted) {
            await this.#closeTopicLocked(topic.id, { kind: 'fallback', reason: 'failure' })
            return this.#unavailableOutcome(topic)
          }
          for (const peer of peers) {
            const recipient = this.#deps.agents.get(peer.session.id)
            if (
              recipient === undefined ||
              recipient.session.id !== peer.session.id ||
              !this.#inWorkspace(recipient, topic.workspace)
            ) {
              continue
            }
            await deliverNotice(
              recipient,
              `Coordination topic ${topic.id} opened for ${resource ?? 'the workspace'}: ${bound(question, 800)}\nThe coordinator records the outcome; this notice is not an approval for any action.`,
              `Coordination topic ${topic.id}`,
              undefined,
              { idle: 'skip' },
            )
          }
          return {
            kind: 'escalated',
            text: `escalated to coordinator Session ${current.manager.sessionId} (#${current.manager.number}) as topic ${topic.id}; continue working, the outcome arrives as a coordination notice.`,
            topicId: topic.id,
            coordinator: current.manager.sessionId,
          }
        }
        const manager = this.#deps.board.currentManager(topic.workspace)
        if (manager !== undefined && manager.sessionId === current.manager.sessionId) {
          this.#log(
            `coordinator: ${manager.sessionId} left the workspace before question delivery; a successor takes over`,
          )
          await this.#closeOpenTopics(manager, 'unavailable', topic.id)
          await this.#deps.board.putManager({ ...manager, status: 'retired' })
        }
        try {
          const next = await this.#selectManagerLocked(topic.workspace)
          const roots = [...new Set([...next.manager.roots, ...topic.participants])]
          if (roots.length !== next.manager.roots.length) {
            const updated = { ...next.manager, roots }
            await this.#deps.board.putManager(updated)
            current = { manager: updated, agent: next.agent }
          } else {
            current = next
          }
        } catch (error) {
          if (!(error instanceof ManagerUnavailableError)) throw error
          this.#log(
            `coordinator: the workspace coordinator could not be created (${error.message})`,
          )
          await this.#closeTopicLocked(topic.id, {
            kind: 'fallback',
            reason: 'unavailable',
          })
          return this.#unavailableOutcome(topic)
        }
      }
      return this.#unavailableOutcome(topic)
    })
  }

  /** Report a question that no eligible coordinator could accept. */
  #unavailableOutcome(topic: TopicRecord): EscalationOutcome {
    return {
      kind: 'unavailable',
      text: `The workspace coordinator was unavailable; the question was recorded as topic ${topic.id} and settled without coordination.`,
      topicId: topic.id,
    }
  }

  /** The model-facing default outcome for a decision that names no text. */
  #decisionOutcome(topic: TopicRecord, holder: string | undefined): string {
    if (topic.resource === undefined) {
      return 'The coordinator acknowledged the question; no resource claim changed.'
    }
    if (holder === undefined) {
      return `No root is assigned ${topic.resource}; it stays unassigned and no root gains write scope.`
    }
    return `${holder} is recorded as holder of ${topic.resource} until a later decision changes it. This is advisory and does not block other roots from acting.`
  }

  /** The state-quo fallback outcome for one reason. */
  #fallbackOutcome(topic: TopicRecord, holder: string | undefined, reason: string): string {
    const why =
      reason === 'timeout'
        ? 'the answer deadline expired'
        : reason === 'unavailable'
          ? 'the coordinator was unavailable'
          : 'the coordinator could not answer'
    if (topic.resource === undefined) {
      return `${why}; no resource claim changed and the asking root continues without coordination.`
    }
    if (holder === undefined) {
      return `${why}; no root is assigned ${topic.resource}, it stays unassigned, and no root gains write scope. The asking root continues without it.`
    }
    return `${why}; ${holder} keeps ${topic.resource} and the other roots continue without it. Write scope is unchanged.`
  }

  /** One published outcome, in the tool-result form. */
  #outcomeText(decision: DecisionRecord): string {
    return decision.decidedBy === 'fallback'
      ? `Recorded fallback outcome for topic ${decision.topicId}: ${decision.outcome}\n${AUTHORITY_LINE}`
      : `Recorded outcome for topic ${decision.topicId}: ${decision.outcome}\n${AUTHORITY_LINE}`
  }

  /**
   * Publish one coordinator decision. The whole close runs under the workspace
   * lock, like rotation, so the status, the current manager, the deadline, and
   * any outcome saved by an interrupted close are read inside one critical
   * section.
   */
  async decide(caller: HostAgentLike, input: DecisionInput): Promise<DecisionOutcome> {
    const record = this.#deps.board.managerOf(caller.session.id)
    if (
      record === undefined ||
      record.status !== 'current' ||
      this.#authorizedCoordinator(record.workspace, caller.session.id) === undefined
    ) {
      return { settled: false, text: DECISION_REFUSAL }
    }
    const manager = record
    const topicId = requireText(input.topicId, 'topicId', 200)
    const topic = this.#deps.board.topic(topicId)
    if (topic === undefined || topic.workspace !== manager.workspace) {
      return { settled: false, text: `Topic ${topicId} is not on this coordinator's board.` }
    }
    const requestedHolder = optionalText(input.holder, 'holder', 200)
    if (requestedHolder !== undefined && topic.resource === undefined) {
      return {
        settled: false,
        text: 'A holder can only be named for a topic that disputes a resource.',
      }
    }
    const requestedOutcome = optionalText(input.outcome, 'outcome', 1000)
    const result = await this.#withLock(manager.workspace, async () => {
      if (this.#authorizedCoordinator(manager.workspace, caller.session.id) === undefined) {
        return undefined
      }
      return this.#closeTopicLocked(topicId, {
        kind: 'decision',
        managerId: manager.sessionId,
        ...(requestedHolder === undefined ? {} : { holder: requestedHolder }),
        ...(requestedOutcome === undefined ? {} : { outcome: requestedOutcome }),
      })
    })
    if (result === undefined) return { settled: false, text: DECISION_REFUSAL }
    if (this.#authorizedCoordinator(manager.workspace, caller.session.id) === undefined) {
      return { settled: result.settled, text: DECISION_PROCESSED }
    }
    return result
  }

  /**
   * Finish an open topic from an outcome that was already recorded: a write
   * interrupted between the decision and the topic/lease/message steps is
   * resumed from that record instead of recording a second outcome.
   */
  async #finishClose(topic: TopicRecord, decision: DecisionRecord): Promise<void> {
    const claim =
      topic.resource === undefined
        ? undefined
        : this.#deps.board.claim(topic.workspace, topic.resource)
    // New decisions receive strictly increasing logical times. Treat an equal
    // recorded time as newer too so legacy rows cannot roll a holder backward.
    const newerLease = claim?.leasedAt !== undefined && claim.leasedAt >= decision.at
    if (claim !== undefined && !newerLease) {
      await this.#deps.board.putClaim({
        ...claim,
        ...(decision.holder === undefined
          ? {}
          : { holder: decision.holder, leasedAt: decision.at }),
        state: decision.holder === undefined ? 'unassigned' : 'held',
      })
    }
    // The outcome message precedes the final close: when this write fails the
    // topic stays open, and the saved decision finishes it on recovery.
    const recorded = this.#deps.board
      .messagesFor(topic.id)
      .some((message) => message.kind === 'outcome')
    if (!recorded) {
      await this.#deps.board.putMessage({
        id: `message-${randomUUID()}`,
        topicId: topic.id,
        workspace: topic.workspace,
        author:
          decision.decidedBy === 'fallback' ? 'fallback' : (decision.coordinator ?? 'fallback'),
        kind: 'outcome',
        text: decision.outcome,
        at: decision.at,
      })
    }
    // Pending deliveries are durable before the close, so a restart or a
    // late-joining asker still receives exactly one outcome.
    for (const sessionId of topic.participants) {
      if (this.#isManager(sessionId)) continue
      if (this.#deps.board.delivery(topic.id, sessionId) !== undefined) continue
      await this.#deps.board.putDelivery({
        topicId: topic.id,
        sessionId,
        workspace: topic.workspace,
        at: decision.at,
      })
    }
    const closed: TopicRecord = {
      ...topic,
      status: 'closed',
      reason: decision.reason,
      outcome: decision.outcome,
      ...(decision.holder === undefined ? {} : { holder: decision.holder }),
      decidedBy:
        decision.decidedBy === 'fallback' ? 'fallback' : (decision.coordinator ?? 'fallback'),
      closedAt: decision.at,
    }
    await this.#deps.board.putTopic(closed)
    await this.#deliverOutcomes(closed)
  }

  /** Record one fallback outcome and finish its topic; the caller holds the lock. */
  async #recordFallbackLocked(
    topic: TopicRecord,
    reason: 'timeout' | 'unavailable' | 'failure',
  ): Promise<DecisionRecord> {
    const claim =
      topic.resource === undefined
        ? undefined
        : this.#deps.board.claim(topic.workspace, topic.resource)
    const holder = claim?.holder
    const decision: DecisionRecord = {
      id: `decision-${randomUUID()}`,
      topicId: topic.id,
      workspace: topic.workspace,
      decidedBy: 'fallback',
      reason,
      ...(holder === undefined ? {} : { holder }),
      outcome: this.#fallbackOutcome(topic, holder, reason),
      at: this.#deps.board.nextDecisionAt(topic.workspace, this.#deps.now()),
    }
    await this.#deps.board.putDecision(decision)
    await this.#finishClose(topic, decision)
    return decision
  }

  /** Close one topic once. Every caller holds the workspace lock. */
  async #closeTopicLocked(
    topicId: string,
    request:
      | {
          readonly kind: 'decision'
          readonly managerId: string
          readonly holder?: string
          readonly outcome?: string
        }
      | { readonly kind: 'fallback'; readonly reason: 'timeout' | 'unavailable' | 'failure' },
  ): Promise<DecisionOutcome> {
    const topic = this.#deps.board.topic(topicId)
    if (topic === undefined) {
      return { settled: false, text: `Topic ${topicId} is not on this coordinator's board.` }
    }
    if (topic.status !== 'open') {
      return {
        settled: false,
        text: `Topic ${topic.id} is already settled; the recorded outcome stands.`,
      }
    }
    const saved = this.#deps.board.decisionFor(topic.id)
    if (saved !== undefined) {
      await this.#finishClose(topic, saved)
      return { settled: saved.decidedBy === 'coordinator', text: this.#outcomeText(saved) }
    }
    if (request.kind === 'fallback') {
      // The deadline is checked inside the serialized close: an error that
      // lands at or after the answer deadline records a timeout, not a failure.
      const deadline = this.#deps.config.answerMinutes * 60_000
      const reason = this.#deps.now() - topic.openedAt >= deadline ? 'timeout' : request.reason
      const decision = await this.#recordFallbackLocked(topic, reason)
      return { settled: false, text: this.#outcomeText(decision) }
    }
    const manager = this.#deps.board.currentManager(topic.workspace)
    if (manager === undefined || manager.sessionId !== request.managerId) {
      return {
        settled: false,
        text: 'Only the current coordinator can publish a decision for this topic.',
      }
    }
    if (this.#deps.now() - topic.openedAt >= this.#deps.config.answerMinutes * 60_000) {
      // At or after the deadline only the timeout outcome is persisted, even
      // when the decision reached this lock first.
      const timeout = await this.#recordFallbackLocked(topic, 'timeout')
      return {
        settled: false,
        text: `Topic ${topic.id} reached its answer deadline; ${this.#outcomeText(timeout)}`,
      }
    }
    const claim =
      topic.resource === undefined
        ? undefined
        : this.#deps.board.claim(topic.workspace, topic.resource)
    if (
      request.holder !== undefined &&
      claim !== undefined &&
      claim.holder !== request.holder &&
      !claim.claims.some((entry) => entry.root === request.holder)
    ) {
      return {
        settled: false,
        text: `${request.holder} has no claim on ${topic.resource ?? 'this resource'}.`,
      }
    }
    const holder = request.holder ?? claim?.holder
    const at = this.#deps.board.nextDecisionAt(topic.workspace, this.#deps.now())
    const decision: DecisionRecord = {
      id: `decision-${randomUUID()}`,
      topicId: topic.id,
      workspace: topic.workspace,
      decidedBy: 'coordinator',
      reason: 'decision',
      coordinator: manager.sessionId,
      ...(holder === undefined ? {} : { holder }),
      outcome: request.outcome ?? this.#decisionOutcome(topic, holder),
      at,
    }
    await this.#deps.board.putDecision(decision)
    await this.#finishClose(topic, decision)
    // The manager record is written inside the same serialized close, from the
    // generation that was current when this topic was settled.
    await this.#deps.board.putManager({
      ...manager,
      failures: 0,
      lastActivityAt: this.#deps.now(),
    })
    return { settled: true, text: this.#outcomeText(decision) }
  }

  /** Close every open topic of one workspace with one fallback reason. Caller holds the lock. */
  async #closeOpenTopics(
    manager: ManagerRecord,
    reason: 'unavailable' | 'failure',
    excludeTopicId?: string,
  ): Promise<void> {
    for (const topic of this.#deps.board.openTopics(manager.workspace)) {
      if (topic.id === excludeTopicId) continue
      // Finish any interrupted publication before closing, so the claim,
      // generation roots, and question message survive the coordinator change.
      await this.#repairTopic(topic)
      await this.#closeTopicLocked(topic.id, { kind: 'fallback', reason })
    }
  }

  /** Resume a manager that disappeared with work outstanding, or settle its topics. */
  async #recoverMissingManager(workspace: string, sessionId: string): Promise<void> {
    const manager = this.#deps.board.currentManager(workspace)
    if (manager === undefined || manager.sessionId !== sessionId) return
    if (this.#deps.agents.get(sessionId) !== undefined) return
    // A user-archived Session stays archived: its topics close without
    // resurrecting the chat, and the next escalation creates a successor.
    if (this.#archived(sessionId)) {
      this.#log(`coordinator: ${sessionId} is archived by the user; its topics close unavailable`)
      await this.#closeOpenTopics(manager, 'unavailable')
      await this.#deps.board.putManager({ ...manager, status: 'retired' })
      return
    }
    if (this.#deps.board.openTopics(workspace).length === 0) return
    try {
      const handle = await this.#deps.agents.resume({
        resumeSessionId: sessionId,
        agentOptions: this.#agentRoute(),
        setup: this.#scopeFor(workspace, manager.number, manager.sessionId),
      })
      if (!this.#inWorkspace(handle.agent, workspace)) {
        this.#log(`coordinator: ${sessionId} resumed outside the workspace; a successor takes over`)
        await this.#closeOpenTopics(manager, 'unavailable')
        await this.#deps.board.putManager({ ...manager, status: 'retired' })
        return
      }
      this.#installScope(manager, handle.agent)
    } catch (error) {
      this.#log(
        `coordinator: ${sessionId} could not resume with work outstanding (${error instanceof Error ? error.message : String(error)})`,
      )
      await this.#closeOpenTopics(manager, 'unavailable')
      await this.#deps.board.putManager({ ...manager, status: 'retired' })
    }
  }

  /**
   * Complete an escalation whose publication was interrupted after its topic
   * became durable. The claim, the generation roots, and the question message
   * are all derived from the topic record, so the incomplete changes are never
   * read without the topic that names them, and a retry finishes the same topic.
   */
  async #repairTopic(topic: TopicRecord): Promise<void> {
    if (topic.resource !== undefined) {
      await this.#recordClaim(topic.workspace, topic.resource, topic.asker)
    }
    const manager = this.#deps.board.currentManager(topic.workspace)
    if (manager !== undefined) {
      const roots = [...new Set([...manager.roots, ...topic.participants])]
      if (roots.length !== manager.roots.length) {
        await this.#deps.board.putManager({ ...manager, roots })
      }
    }
    const recorded = this.#deps.board
      .messagesFor(topic.id)
      .some((message) => message.kind === 'question')
    if (!recorded) {
      await this.#deps.board.putMessage({
        id: `message-${randomUUID()}`,
        topicId: topic.id,
        workspace: topic.workspace,
        author: topic.asker,
        kind: 'question',
        text: topic.question,
        at: topic.openedAt,
      })
    }
  }

  /**
   * Evaluate interrupted escalation publication, interrupted closes,
   * deadlines, immediate handover with open work, and pending deliveries.
   * Quiet turnover waits for the next escalation. Called by the Host timer
   * and by tests with a controlled clock.
   */
  async evaluate(): Promise<void> {
    const deadline = this.#deps.config.answerMinutes * 60_000
    for (const topic of this.#deps.board.topics()) {
      if (topic.status !== 'open') continue
      await this.#withLock(topic.workspace, async () => {
        const current = this.#deps.board.topic(topic.id)
        if (current === undefined) return
        if (current.status === 'open') await this.#repairTopic(current)
        // A close interrupted after its outcome was saved finishes from it.
        const saved = this.#deps.board.decisionFor(current.id)
        if (saved !== undefined) {
          if (current.status === 'open') await this.#finishClose(current, saved)
          return
        }
        if (current.status !== 'open') return
        if (this.#deps.now() - current.openedAt < deadline) {
          const manager = this.#deps.board.currentManager(current.workspace)
          const live =
            manager === undefined
              ? undefined
              : this.#authorizedCoordinator(current.workspace, manager.sessionId)
          if (live === undefined) return
          const accepted = await this.#sendQuestion(current, live)
          if (!accepted) {
            this.#log(
              `coordinator: the question of ${current.id} was not accepted; delivery will be retried`,
            )
          }
          return
        }
        await this.#closeTopicLocked(current.id, { kind: 'fallback', reason: 'timeout' })
      })
    }
    for (const workspace of this.#deps.board.workspaces()) {
      const manager = this.#deps.board.currentManager(workspace)
      if (manager === undefined) continue
      if (this.#deps.agents.get(manager.sessionId) === undefined) {
        await this.#withLock(workspace, () =>
          this.#recoverMissingManager(workspace, manager.sessionId),
        )
      }
      const current = this.#deps.board.currentManager(workspace)
      if (current === undefined) continue
      const live = this.#deps.agents.get(current.sessionId)
      if (live === undefined) continue
      await this.#withLock(workspace, async () => {
        const now = this.#deps.board.currentManager(workspace)
        if (now === undefined || now.sessionId !== current.sessionId) return
        const agent = this.#deps.agents.get(now.sessionId)
        if (agent === undefined) return
        const open = this.#deps.board.openTopics(workspace).length
        const immediate = this.#immediateDue(now, agent)
        const quiet = this.#quietDue(now, agent)
        if (quiet && open > 0 && !now.rotationPending) {
          // Defer the quiet point until the topics close and another escalation arrives.
          await this.#deps.board.putManager({ ...now, rotationPending: true })
        }
        // Quiet turnover is lazy: the next escalation replaces the manager
        // when it needs one. Hard pressure with open work still hands over now.
        if (!immediate || open === 0) return
        try {
          await this.#succeed(now, true)
        } catch (error) {
          this.#log(
            `coordinator: the rotation of ${now.sessionId} failed (${error instanceof Error ? error.message : String(error)})`,
          )
        }
      })
    }
    // A live recipient that rejected an outcome, or whose sent marker failed,
    // gets the durable pending delivery on the next evaluation.
    for (const agent of this.#deps.agents.list()) {
      await this.#deliverPending(agent)
    }
  }

  /**
   * Record one coordinator turn outcome: a successful turn resets consecutive
   * failures and refreshes activity, a failed turn settles the manager's open
   * topics with the failure fallback and may rotate the manager immediately.
   */
  async recordTurnResult(sessionId: string, failed: boolean): Promise<void> {
    const manager = this.#deps.board.managerOf(sessionId)
    if (manager === undefined || manager.status !== 'current') return
    await this.#withLock(manager.workspace, async () => {
      const current = this.#deps.board.managerOf(sessionId)
      if (current === undefined || current.status !== 'current') return
      const at = this.#deps.now()
      if (!failed) {
        await this.#deps.board.putManager({ ...current, failures: 0, lastActivityAt: at })
        return
      }
      const updated: ManagerRecord = {
        ...current,
        failures: current.failures + 1,
        lastActivityAt: at,
      }
      await this.#deps.board.putManager(updated)
      // A manager whose turn errored cannot answer its outstanding topics.
      await this.#closeOpenTopics(updated, 'failure')
      if (updated.failures < this.#deps.config.consecutiveFailures) return
      // Replace a failed manager lazily, with the next escalation.
      await this.#deps.board.putManager({ ...updated, status: 'retired' })
    })
  }

  /**
   * Mark one manager unavailable: its open topics close with the fallback and
   * the generation retires. The next escalation creates a successor.
   */
  async managerUnavailable(sessionId: string): Promise<void> {
    const manager = this.#deps.board.managerOf(sessionId)
    if (manager === undefined || manager.status !== 'current') return
    await this.#withLock(manager.workspace, async () => {
      const current = this.#deps.board.managerOf(sessionId)
      if (current === undefined || current.status !== 'current') return
      await this.#closeOpenTopics(current, 'unavailable')
      await this.#deps.board.putManager({ ...current, status: 'retired' })
    })
  }
}

/** Whether one raw coordinator tool argument names a known action. */
export function coordinatorAction(value: unknown): 'escalate' | 'decide' | undefined {
  if (!isRecord(value)) return undefined
  const action = value.action
  return action === 'escalate' || action === 'decide' ? action : undefined
}
