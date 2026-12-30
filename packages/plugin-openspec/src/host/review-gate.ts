import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import {
  type CallableReviewer,
  type CanonicalAdmission,
  readCanonicalAdmission,
  resolveEffectiveReviewState,
  SessionOverlayTable,
  type SessionReviewOverlay,
  selectCallableReviewer,
} from './review-admission.js'
import {
  REVIEWER_LABELS,
  REVIEWER_PROVIDERS,
  REVIEWER_TOOLS,
  type ReviewerId,
  reviewerCandidates,
} from './reviewers.js'

export const GATE_NOTICES = {
  incomplete:
    'Полный план не собран. Завершите proposal, design, delta specs и tasks; до полного плана ревью не запускается.',
  pending:
    'Независимое ревью не пройдено. Запустите настроенного независимого ревьюера для текущего плана.',
  stale: 'План изменился после ревью. Запустите новое независимое ревью текущего плана.',
  findings: 'Ревьюер вернул FINDINGS. Исправьте замечания и повторите ревью с тем же ревьюером.',
  reviewing: 'Идёт независимое ревью. План и Apply закрыты до PASS.',
  unavailable:
    'Ревью не завершено: независимый ревьюер недоступен. Можно обсудить черновик или повторить проверку.',
  draft:
    'Ревью не завершено · обсуждение черновика. Это не согласованный план и не допуск к Apply или реализации.\n\n',
  cancelled: 'Ревью отменено. План остаётся черновиком до явного повторного запуска ревью.',
} as const

type Role = 'author' | 'implementer' | 'reviewer'
type Mode = 'explore' | 'plan'

interface Binding {
  readonly workspace: string
  change?: string
  pendingNewChange: boolean
  role: Role
  interactive: boolean
}

export interface GateChunk {
  readonly type: string
  readonly index?: number
  readonly blockType?: string
  readonly text?: string
  readonly block?: { readonly type?: string; readonly text?: string }
  readonly [key: string]: unknown
}

export interface BridgeSession {
  readonly header?: {
    readonly parentSession?: string
    readonly origin?: string
    readonly createdAt?: number
  }
  snapshotEvents?: () => readonly unknown[]
}

export interface BridgeAgent {
  readonly id: string
  readonly session?: BridgeSession
  steer?: (message: never) => void
}

export interface SubagentInfo {
  readonly id: string
  readonly parentSessionId: string
  readonly provider: string
}

export interface SubagentEndInfo extends SubagentInfo {
  readonly stopReason?: string
}

export interface ReviewGateOptions {
  readonly workspaceOf?: (sessionId: string) => string | undefined
  readonly changesOf?: (workspace: string) => readonly string[]
  readonly evaluateCanonical?: (workspace: string, change: string) => Promise<CanonicalAdmission>
  readonly isReviewerCallable?: (sessionId: string, tool: string) => boolean
  readonly reviewerPreference?: () => ReviewerId
}

const MANAGED_MUTATIONS = new Set(['write', 'edit', 'apply_patch'])
const REVIEWER_TOOLS_SET = new Set(Object.values(REVIEWER_TOOLS))
const EXPLORE_RE = /(?:^|\s)\/openspec-explore\b|\bopenspec-explore\b/iu
const PROPOSE_RE = /(?:^|\s)\/openspec-propose\b|\bopenspec-propose\b/iu
const NAMED_RE = /\/openspec-(?:update-change|apply-change)\s+([a-z0-9][a-z0-9-]*)/iu
const NEW_CHANGE_RE = /\bopenspec\s+new\s+change(?:\s+([a-z0-9][a-z0-9-]*))?/iu
const CHANGE_PATH_RE = /openspec[\\/]+changes[\\/]+([a-z0-9][a-z0-9-]*)(?:[\\/]|$)/iu
const WORKTREE_RE = /[\\/]\.agents[\\/]+worktrees[\\/]+([^\\/]+)/iu

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (
          typeof block === 'object' &&
          block !== null &&
          typeof (block as { text?: unknown }).text === 'string'
        ) {
          return (block as { text: string }).text
        }
        return ''
      })
      .join('\n')
  }
  return ''
}

function messageText(messages: unknown): string {
  if (!Array.isArray(messages)) return ''
  return messages
    .map((message) => contentText((message as { content?: unknown } | null)?.content))
    .join('\n')
}

function toolPath(args: unknown): string | undefined {
  if (typeof args === 'string') {
    const patch = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/mu.exec(args)
    if (patch?.[1] !== undefined) return patch[1].trim()
    try {
      args = JSON.parse(args) as unknown
    } catch {
      return undefined
    }
  }
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return undefined
  const record = args as Record<string, unknown>
  for (const key of ['file_path', 'filePath', 'path', 'target_file']) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return undefined
}

function toolArgumentText(args: unknown): string {
  if (typeof args === 'string') return args
  try {
    return JSON.stringify(args)
  } catch {
    return ''
  }
}

function isSubagentSession(agent: BridgeAgent): boolean {
  return agent.session?.header?.origin === 'subagent'
}

function providerMatchesTool(tool: string, provider: string): boolean {
  const reviewer = (Object.keys(REVIEWER_TOOLS) as ReviewerId[]).find(
    (id) => REVIEWER_TOOLS[id] === tool,
  )
  return reviewer !== undefined && REVIEWER_PROVIDERS[reviewer] === provider
}

export class ReviewGate {
  readonly overlays = new SessionOverlayTable()
  readonly #bindings = new Map<string, Binding>()
  readonly #specFlow = new Set<string>()
  readonly #modes = new Map<string, Mode>()
  readonly #pendingReviewer = new Map<string, { readonly change: string; readonly tool: string }>()
  readonly #activeReviewer = new Map<string, string>()
  readonly #reviewerParent = new Map<string, string>()
  readonly #reviewerTool = new Map<string, string>()
  readonly #reviewDone = new Set<string>()
  readonly #failedTools = new Map<string, Set<string>>()
  readonly #workspaceOf?: (sessionId: string) => string | undefined
  readonly #changesOf: (workspace: string) => readonly string[]
  readonly #evaluateCanonical: (workspace: string, change: string) => Promise<CanonicalAdmission>
  readonly #isReviewerCallable?: (sessionId: string, tool: string) => boolean
  readonly #reviewerPreference: () => ReviewerId
  #disposed = false

  constructor(options: ReviewGateOptions = {}) {
    this.#workspaceOf = options.workspaceOf
    this.#changesOf = options.changesOf ?? ((workspace) => listActiveChanges(workspace))
    this.#evaluateCanonical = options.evaluateCanonical ?? readCanonicalAdmission
    this.#isReviewerCallable = options.isReviewerCallable
    this.#reviewerPreference = options.reviewerPreference ?? (() => 'codex')
  }

  get disposed(): boolean {
    return this.#disposed
  }

  specFlow(sessionId: string): boolean {
    return this.#specFlow.has(sessionId)
  }

  mode(sessionId: string): Mode | undefined {
    return this.#modes.get(sessionId)
  }

  binding(sessionId: string):
    | Readonly<{
        workspace: string
        change?: string
        pendingNewChange: boolean
        role: Role
        interactive: boolean
      }>
    | undefined {
    return this.#bindings.get(sessionId)
  }

  private ensureWorkspace(sessionId: string, workspace?: string): string | undefined {
    if (workspace !== undefined) return workspace
    return this.#workspaceOf?.(sessionId)
  }

  private bind(sessionId: string, workspace: string, patch: Partial<Binding>): Binding {
    const existing = this.#bindings.get(sessionId)
    const next: Binding = {
      workspace,
      ...(existing?.change === undefined ? {} : { change: existing.change }),
      pendingNewChange: existing?.pendingNewChange ?? true,
      role: existing?.role ?? 'author',
      interactive: existing?.interactive ?? true,
      ...patch,
    }
    this.#bindings.set(sessionId, next)
    return next
  }

  private bindFromWorkspaceOrChanges(
    sessionId: string,
    workspace: string,
    text: string,
  ): Binding | undefined {
    if (this.#modes.get(sessionId) === 'explore') return undefined
    const worktree = WORKTREE_RE.exec(workspace)?.[1]
    const active = this.#changesOf(workspace)
    if (worktree !== undefined && active.includes(worktree)) {
      return this.bind(sessionId, workspace, {
        change: worktree,
        pendingNewChange: false,
        role: 'author',
        interactive: true,
      })
    }
    for (const change of active) {
      if (
        new RegExp(
          `(?:^|[^a-z0-9-])${change.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?:[^a-z0-9-]|$)`,
          'iu',
        ).test(text)
      ) {
        return this.bind(sessionId, workspace, {
          change,
          pendingNewChange: false,
          role: 'author',
          interactive: true,
        })
      }
    }
    return undefined
  }

  private bindNamedChange(sessionId: string, workspace: string, named: string): boolean {
    const active = this.#changesOf(workspace)
    if (!active.includes(named)) return false
    this.#modes.set(sessionId, 'plan')
    this.#specFlow.add(sessionId)
    this.bind(sessionId, workspace, {
      change: named,
      pendingNewChange: false,
      role: 'author',
      interactive: true,
    })
    return true
  }

  observeText(sessionId: string, text: string, workspace?: string): void {
    const resolved = this.ensureWorkspace(sessionId, workspace)
    if (resolved === undefined) return
    const explore = EXPLORE_RE.test(text)
    const propose = PROPOSE_RE.test(text)
    const named = NAMED_RE.exec(text)?.[1]
    const newChange = NEW_CHANGE_RE.exec(text)
    if (explore && !propose && named === undefined && newChange === null) {
      this.#specFlow.add(sessionId)
      this.#modes.set(sessionId, 'explore')
      return
    }
    if (propose) {
      this.#specFlow.add(sessionId)
      this.#modes.set(sessionId, 'plan')
      this.bind(sessionId, resolved, { pendingNewChange: true, role: 'author', interactive: true })
      return
    }
    if (newChange !== null) {
      this.#specFlow.add(sessionId)
      this.#modes.set(sessionId, 'plan')
      const change = newChange[1]
      if (change === undefined) {
        this.bind(sessionId, resolved, {
          pendingNewChange: true,
          role: 'author',
          interactive: true,
        })
      } else {
        this.bind(sessionId, resolved, {
          change,
          pendingNewChange: false,
          role: 'author',
          interactive: true,
        })
      }
      return
    }
    if (named !== undefined) {
      this.bindNamedChange(sessionId, resolved, named)
      return
    }
    if (this.#modes.get(sessionId) === 'explore') return
    const bound = this.bindFromWorkspaceOrChanges(sessionId, resolved, text)
    if (bound !== undefined) {
      this.#modes.set(sessionId, 'plan')
      this.#specFlow.add(sessionId)
    }
  }

  observePreStep(payload: { readonly agent?: BridgeAgent; readonly messages?: unknown }): void {
    if (this.#disposed || payload.agent?.id === undefined) return
    this.observeText(payload.agent.id, messageText(payload.messages))
  }

  observeToolIntent(sessionId: string, name: string, args: unknown, workspace?: string): void {
    const resolved = this.ensureWorkspace(sessionId, workspace)
    if (resolved === undefined) return
    const text = toolArgumentText(args)
    if (EXPLORE_RE.test(text) && !PROPOSE_RE.test(text) && !NAMED_RE.test(text)) {
      this.#specFlow.add(sessionId)
      this.#modes.set(sessionId, 'explore')
      return
    }
    if (PROPOSE_RE.test(text)) {
      this.#specFlow.add(sessionId)
      this.#modes.set(sessionId, 'plan')
      this.bind(sessionId, resolved, { pendingNewChange: true, role: 'author', interactive: true })
    }
    const newChange = NEW_CHANGE_RE.exec(text)
    if (newChange !== null) {
      this.#specFlow.add(sessionId)
      this.#modes.set(sessionId, 'plan')
      const change = newChange[1]
      if (change === undefined) {
        this.bind(sessionId, resolved, {
          pendingNewChange: true,
          role: 'author',
          interactive: true,
        })
      } else {
        this.bind(sessionId, resolved, {
          change,
          pendingNewChange: false,
          role: 'author',
          interactive: true,
        })
      }
    }
    const named = NAMED_RE.exec(text)?.[1]
    if (named !== undefined) this.bindNamedChange(sessionId, resolved, named)
    const existing = this.#bindings.get(sessionId)
    const path = toolPath(args)
    const fromPath =
      path === undefined ? undefined : CHANGE_PATH_RE.exec(path.replaceAll('\\', '/'))?.[1]
    const planningWrite = MANAGED_MUTATIONS.has(name) || name === 'write' || name === 'edit'
    if (fromPath !== undefined && (this.#modes.get(sessionId) !== 'explore' || planningWrite)) {
      this.#specFlow.add(sessionId)
      this.#modes.set(sessionId, 'plan')
      this.bind(sessionId, resolved, {
        change: fromPath,
        pendingNewChange: false,
        role: existing?.role ?? 'author',
        interactive: existing?.interactive ?? true,
      })
    }
  }

  async observeToolResult(
    exec: {
      readonly agent?: { readonly id?: string }
      readonly name?: string
      readonly arguments?: unknown
    },
    result: { readonly isError?: boolean },
  ): Promise<void> {
    if (this.#disposed || typeof exec.agent?.id !== 'string' || exec.name === undefined) return
    const sessionId = exec.agent.id
    if (REVIEWER_TOOLS_SET.has(exec.name)) {
      const binding = this.#bindings.get(sessionId)
      if (binding?.change === undefined || binding.role === 'reviewer') return
      if (result.isError === true) {
        this.recordFailedTool(sessionId, exec.name)
        this.failReviewAttempt(sessionId)
      } else {
        await this.settleReviewAttempt(sessionId)
      }
      return
    }
    if (result.isError === true) return
    if (!MANAGED_MUTATIONS.has(exec.name)) return
    const path = toolPath(exec.arguments)
    if (path === undefined) return
    const change = CHANGE_PATH_RE.exec(path.replaceAll('\\', '/'))?.[1]
    if (change === undefined) return
    const workspace = this.#bindings.get(sessionId)?.workspace ?? this.ensureWorkspace(sessionId)
    if (workspace === undefined) return
    const existing = this.#bindings.get(sessionId)
    this.bind(sessionId, workspace, {
      change,
      pendingNewChange: false,
      role: existing?.role ?? 'author',
      interactive: existing?.interactive ?? true,
    })
    this.#modes.set(sessionId, 'plan')
    this.#specFlow.add(sessionId)
  }

  observeSubagentStart(info: SubagentInfo): void {
    if (this.#disposed) return
    const parent = this.#bindings.get(info.parentSessionId)
    if (parent === undefined) return
    const pending = this.#pendingReviewer.get(info.parentSessionId)
    const reviewer =
      pending !== undefined &&
      parent.change !== undefined &&
      providerMatchesTool(pending.tool, info.provider)
    if (reviewer) this.#pendingReviewer.delete(info.parentSessionId)
    const role: Role = reviewer ? 'reviewer' : 'implementer'
    this.#bindings.set(info.id, {
      workspace: parent.workspace,
      ...(parent.change === undefined ? {} : { change: parent.change }),
      pendingNewChange: parent.pendingNewChange,
      role,
      interactive: false,
    })
    if (reviewer && pending !== undefined) {
      this.#activeReviewer.set(info.parentSessionId, info.id)
      this.#reviewerParent.set(info.id, info.parentSessionId)
      this.#reviewerTool.set(info.id, pending.tool)
      this.#specFlow.add(info.id)
      this.#modes.set(info.id, 'plan')
    }
  }

  async observeSubagentEnd(info: SubagentEndInfo): Promise<void> {
    if (this.#disposed) return
    const parentId = this.#reviewerParent.get(info.id)
    if (parentId === undefined) return
    const tool = this.#reviewerTool.get(info.id) ?? ''
    this.#reviewerParent.delete(info.id)
    this.#reviewerTool.delete(info.id)
    if (this.#activeReviewer.get(parentId) === info.id) this.#activeReviewer.delete(parentId)
    const failed = info.stopReason !== undefined && info.stopReason !== 'completed'
    if (failed) {
      if (tool !== '') this.recordFailedTool(parentId, tool)
      this.failReviewAttempt(parentId)
    } else {
      await this.settleReviewAttempt(parentId)
    }
  }

  private replaySession(agent: BridgeAgent): void {
    const open = new Map<string, string>()
    for (const raw of agent.session?.snapshotEvents?.() ?? []) {
      const event = raw as { type?: string; data?: Record<string, unknown> }
      if (event.type === 'user/message') {
        const data = event.data ?? {}
        this.observeText(agent.id, contentText(data.content ?? data.message))
      } else if (event.type === 'tool/call') {
        const data = event.data ?? {}
        if (typeof data.name === 'string') {
          this.observeToolIntent(agent.id, data.name, data.arguments)
          if (typeof data.callId === 'string') open.set(data.callId, data.name)
        }
      } else if (event.type === 'tool/result') {
        const data = event.data ?? {}
        const message = data.message as { toolCallId?: unknown } | undefined
        if (typeof message?.toolCallId === 'string') open.delete(message.toolCallId)
      }
    }
    const binding = this.#bindings.get(agent.id)
    if (binding?.change === undefined) return
    for (const name of open.values()) {
      if (REVIEWER_TOOLS_SET.has(name)) {
        this.#pendingReviewer.set(agent.id, { change: binding.change, tool: name })
        this.overlays.transition(agent.id, binding.change, 'start-review')
        break
      }
    }
  }

  rebuildFromSession(agent: BridgeAgent): void {
    if (this.#disposed || agent.session?.snapshotEvents === undefined) return
    if (isSubagentSession(agent)) {
      const parentId = agent.session?.header?.parentSession
      if (parentId === undefined) return
      const parent = this.#bindings.get(parentId)
      if (parent === undefined) return
      const pending = this.#pendingReviewer.get(parentId)
      const reviewer = pending !== undefined && parent.change !== undefined
      if (reviewer) this.#pendingReviewer.delete(parentId)
      this.#bindings.set(agent.id, {
        workspace: parent.workspace,
        ...(parent.change === undefined ? {} : { change: parent.change }),
        pendingNewChange: parent.pendingNewChange,
        role: reviewer ? 'reviewer' : 'implementer',
        interactive: false,
      })
      if (reviewer && pending !== undefined) {
        this.#activeReviewer.set(parentId, agent.id)
        this.#reviewerParent.set(agent.id, parentId)
        this.#reviewerTool.set(agent.id, pending.tool)
      }
      return
    }
    this.replaySession(agent)
  }

  rebuildFromAgents(agents: readonly BridgeAgent[]): void {
    if (this.#disposed) return
    const topLevel = agents.filter((agent) => !isSubagentSession(agent))
    for (const agent of topLevel) this.replaySession(agent)
    const children = agents
      .filter((agent) => isSubagentSession(agent))
      .sort(
        (left, right) =>
          (left.session?.header?.createdAt ?? 0) - (right.session?.header?.createdAt ?? 0),
      )
    for (const child of children) {
      const parentId = child.session?.header?.parentSession
      const parent = parentId === undefined ? undefined : this.#bindings.get(parentId)
      if (parent === undefined) continue
      this.#bindings.set(child.id, {
        workspace: parent.workspace,
        ...(parent.change === undefined ? {} : { change: parent.change }),
        pendingNewChange: parent.pendingNewChange,
        role: 'implementer',
        interactive: false,
      })
    }
    const latestChild = new Map<string, string>()
    for (const child of children) {
      const parentId = child.session?.header?.parentSession
      if (parentId !== undefined) latestChild.set(parentId, child.id)
    }
    for (const [parentId, childId] of latestChild) {
      const pending = this.#pendingReviewer.get(parentId)
      const parent = this.#bindings.get(parentId)
      const child = this.#bindings.get(childId)
      if (pending === undefined || parent?.change === undefined || child === undefined) continue
      this.#pendingReviewer.delete(parentId)
      this.#bindings.set(childId, { ...child, role: 'reviewer' })
      this.#activeReviewer.set(parentId, childId)
      this.#reviewerParent.set(childId, parentId)
      this.#reviewerTool.set(childId, pending.tool)
      this.#specFlow.add(childId)
      this.#modes.set(childId, 'plan')
    }
  }

  forgetAgent(agentId: string): void {
    this.#bindings.delete(agentId)
    this.#specFlow.delete(agentId)
    this.#modes.delete(agentId)
    this.#pendingReviewer.delete(agentId)
    this.#activeReviewer.delete(agentId)
    this.#reviewDone.delete(agentId)
    this.#failedTools.delete(agentId)
    const parentId = this.#reviewerParent.get(agentId)
    if (parentId !== undefined && this.#activeReviewer.get(parentId) === agentId)
      this.#activeReviewer.delete(parentId)
    this.#reviewerParent.delete(agentId)
    this.#reviewerTool.delete(agentId)
  }

  reviewerCallable(sessionId: string, tool: string): boolean {
    if (this.#isReviewerCallable !== undefined) return this.#isReviewerCallable(sessionId, tool)
    const preferred = this.#reviewerPreference()
    return reviewerCandidates(preferred).some((reviewer) => REVIEWER_TOOLS[reviewer] === tool)
  }

  callableReviewer(sessionId: string): CallableReviewer | null {
    const failed = this.#failedTools.get(sessionId)
    return selectCallableReviewer(
      this.#reviewerPreference(),
      (tool) => failed?.has(tool) !== true && this.reviewerCallable(sessionId, tool),
    )
  }

  private overlayFor(
    sessionId: string,
    binding: Binding,
    canonical: CanonicalAdmission,
  ): SessionReviewOverlay | undefined {
    const key = binding.change ?? `pending:${sessionId}`
    const stored = this.overlays.get(sessionId, key)
    if (stored !== undefined) return stored
    if (
      binding.change !== undefined &&
      canonical.state !== 'pass' &&
      canonical.state !== 'incomplete' &&
      this.callableReviewer(sessionId) === null
    ) {
      return 'unavailable'
    }
    return undefined
  }

  async stateFor(sessionId: string): Promise<{
    readonly binding?: Binding
    readonly canonical?: CanonicalAdmission
    readonly overlay?: SessionReviewOverlay
    readonly effective?: ReturnType<typeof resolveEffectiveReviewState>
  }> {
    const binding = this.#bindings.get(sessionId)
    if (binding === undefined) return {}
    const canonical: CanonicalAdmission =
      binding.change === undefined
        ? { state: 'incomplete', reason: 'change has not been created yet' }
        : await this.#evaluateCanonical(binding.workspace, binding.change)
    if (canonical.state === 'pass' || canonical.state === 'findings') {
      this.#failedTools.delete(sessionId)
    }
    const key = binding.change ?? `pending:${sessionId}`
    if (canonical.state === 'pass') {
      this.overlays.clear(sessionId, key)
      this.#reviewDone.delete(sessionId)
    } else if (
      this.overlays.get(sessionId, key) === 'reviewing' &&
      !this.#activeReviewer.has(sessionId) &&
      this.#reviewDone.has(sessionId) &&
      (canonical.state === 'findings' || canonical.state === 'stale')
    ) {
      this.overlays.clear(sessionId, key)
      this.#reviewDone.delete(sessionId)
    }
    const overlay = this.overlayFor(sessionId, binding, canonical)
    return {
      binding,
      canonical,
      ...(overlay === undefined ? {} : { overlay }),
      ...(overlay === undefined
        ? {}
        : { effective: resolveEffectiveReviewState(canonical.state, overlay) }),
    }
  }

  transition(
    sessionId: string,
    action: Parameters<SessionOverlayTable['transition']>[2],
  ): SessionReviewOverlay | undefined {
    const binding = this.#bindings.get(sessionId)
    if (binding === undefined) return undefined
    const key = binding.change ?? `pending:${sessionId}`
    let current = this.overlays.get(sessionId, key)
    if (
      action === 'discuss-draft' &&
      current === undefined &&
      this.callableReviewer(sessionId) === null
    ) {
      current = this.overlays.transition(sessionId, key, 'review-unavailable')
    }
    const next = this.overlays.transition(sessionId, key, action)
    if (next === 'reviewing') {
      this.#reviewDone.delete(sessionId)
      this.#failedTools.delete(sessionId)
      this.#modes.set(sessionId, 'plan')
      this.#specFlow.add(sessionId)
    }
    if (next === 'unavailable') this.#failedTools.delete(sessionId)
    return next
  }

  private recordFailedTool(sessionId: string, tool: string): void {
    const set = this.#failedTools.get(sessionId) ?? new Set<string>()
    set.add(tool)
    this.#failedTools.set(sessionId, set)
  }

  private failReviewAttempt(sessionId: string): void {
    const binding = this.#bindings.get(sessionId)
    if (binding?.change === undefined) return
    const key = binding.change
    if (this.overlays.get(sessionId, key) !== 'reviewing') return
    this.#reviewDone.delete(sessionId)
    if (this.callableReviewer(sessionId) === null) {
      this.overlays.transition(sessionId, key, 'review-unavailable')
    } else {
      this.overlays.clear(sessionId, key)
    }
  }

  private async settleReviewAttempt(sessionId: string): Promise<void> {
    const binding = this.#bindings.get(sessionId)
    if (binding?.change === undefined) return
    const key = binding.change
    if (this.overlays.get(sessionId, key) !== 'reviewing') return
    const canonical = await this.#evaluateCanonical(binding.workspace, binding.change)
    if (
      canonical.state === 'pass' ||
      canonical.state === 'findings' ||
      canonical.state === 'stale'
    ) {
      this.overlays.clear(sessionId, key)
      this.#reviewDone.delete(sessionId)
      return
    }
    this.#reviewDone.add(sessionId)
  }

  async preTool(
    exec: {
      readonly agent?: { readonly id?: string }
      readonly name?: string
      readonly arguments?: unknown
    },
    next: () => Promise<{ readonly kind: string; readonly reason?: string }>,
  ): Promise<{ readonly kind: string; readonly reason?: string }> {
    const sessionId = exec.agent?.id
    if (this.#disposed || typeof sessionId !== 'string' || exec.name === undefined) return next()
    this.observeToolIntent(sessionId, exec.name, exec.arguments)
    const binding = this.#bindings.get(sessionId)
    if (binding === undefined) return next()
    if (REVIEWER_TOOLS_SET.has(exec.name)) {
      if (binding.role === 'reviewer') return next()
      if (binding.change === undefined) {
        return {
          kind: 'deny',
          reason: `Spec review gate: ${GATE_NOTICES.incomplete}`,
        }
      }
      const state = await this.stateFor(sessionId)
      if (state.canonical?.state === 'pass') return next()
      if (state.canonical?.state === 'incomplete') {
        return { kind: 'deny', reason: `Spec review gate: ${GATE_NOTICES.incomplete}` }
      }
      if (
        state.overlay === 'draft' ||
        state.overlay === 'cancelled' ||
        state.overlay === 'unavailable'
      ) {
        return {
          kind: 'deny',
          reason: `Spec review gate: review is not active (${state.overlay}); explicit retry is required before starting a reviewer.`,
        }
      }
      if (this.#activeReviewer.has(sessionId)) {
        return {
          kind: 'deny',
          reason: 'Spec review gate: independent review is already in progress.',
        }
      }
      const key = binding.change
      this.#pendingReviewer.set(sessionId, { change: binding.change, tool: exec.name })
      this.overlays.transition(sessionId, key, 'start-review')
      this.#reviewDone.delete(sessionId)
      return next()
    }
    if (!MANAGED_MUTATIONS.has(exec.name)) return next()
    if (binding.role === 'reviewer') {
      return { kind: 'deny', reason: 'Spec-review gate: reviewer sessions are read-only.' }
    }
    const state = await this.stateFor(sessionId)
    if (state.canonical?.state === 'pass') return next()
    const path = toolPath(exec.arguments)
    const normalized = path === undefined ? undefined : resolve(binding.workspace, path)
    const changeDir =
      binding.change === undefined
        ? undefined
        : resolve(binding.workspace, 'openspec', 'changes', binding.change)
    const reviewsDir = resolve(binding.workspace, 'reviews')
    const allowed =
      normalized !== undefined &&
      ((changeDir !== undefined &&
        (normalized === changeDir || normalized.startsWith(`${changeDir}${sep}`))) ||
        normalized === reviewsDir ||
        normalized.startsWith(`${reviewsDir}${sep}`))
    if (allowed) return next()
    return {
      kind: 'deny',
      reason: `Spec-review gate: spec review has not passed for ${binding.change ?? 'the pending change'}.`,
    }
  }

  private noticeFor(sessionId: string, state: Awaited<ReturnType<ReviewGate['stateFor']>>): string {
    const canonical = state.canonical
    if (state.overlay === 'draft') return GATE_NOTICES.draft
    if (state.overlay === 'unavailable') return GATE_NOTICES.unavailable
    if (state.overlay === 'cancelled') return GATE_NOTICES.cancelled
    if (state.overlay === 'reviewing') return GATE_NOTICES.reviewing
    if (canonical?.state === 'incomplete') return GATE_NOTICES.incomplete
    if (canonical?.state === 'findings') {
      const reviewer = canonical.reviewer ?? this.callableReviewer(sessionId)?.reviewer
      const label =
        reviewer === undefined
          ? ''
          : ` Ревьюер: ${REVIEWER_LABELS[reviewer as ReviewerId] ?? reviewer}.`
      return `${GATE_NOTICES.findings}${label}`
    }
    const callable = this.callableReviewer(sessionId)
    const hint =
      callable === null ? '' : ` Ревьюер: ${REVIEWER_LABELS[callable.reviewer]} (${callable.tool}).`
    if (canonical?.state === 'stale') return `${GATE_NOTICES.stale}${hint}`
    if (canonical?.state === 'pending') return `${GATE_NOTICES.pending}${hint}`
    return GATE_NOTICES.incomplete
  }

  async *stream<T extends GateChunk>(
    options: { readonly sessionId?: unknown; readonly purpose?: unknown },
    next: () => AsyncIterable<T>,
  ): AsyncIterable<T> {
    const sessionId = typeof options.sessionId === 'string' ? options.sessionId : undefined
    const binding = sessionId === undefined ? undefined : this.#bindings.get(sessionId)
    if (
      this.#disposed ||
      sessionId === undefined ||
      options.purpose !== undefined ||
      binding === undefined ||
      !binding.interactive
    ) {
      yield* next()
      return
    }
    const chunks: T[] = []
    for await (const chunk of next()) {
      if (this.#disposed) return
      chunks.push(chunk)
    }
    if (this.#disposed) return
    const state = await this.stateFor(sessionId)
    if (state.binding === undefined) {
      yield* chunks
      return
    }
    if (state.canonical?.state === 'pass') {
      yield* chunks
      return
    }
    if (chunks.some(hasToolCall)) {
      yield* filterToolChunks(chunks)
      return
    }
    if (state.overlay === 'draft') {
      const text = chunksText(chunks)
      yield* syntheticTextChunks(GATE_NOTICES.draft + text) as T[]
      return
    }
    yield* syntheticTextChunks(this.noticeFor(sessionId, state)) as T[]
  }

  async onTurnStopping(agent: BridgeAgent): Promise<void> {
    if (this.#disposed || agent.id === undefined) return
    let state = await this.stateFor(agent.id)
    if (state.binding === undefined || state.binding.interactive === false) return
    if (state.canonical?.state === 'pass') return
    if (state.overlay === 'reviewing') {
      if (!this.#activeReviewer.has(agent.id) && this.#reviewDone.has(agent.id)) {
        this.overlays.clear(agent.id, state.binding.change ?? `pending:${agent.id}`)
        this.#reviewDone.delete(agent.id)
        state = await this.stateFor(agent.id)
        if (state.overlay !== undefined) return
      } else {
        return
      }
    } else if (state.overlay !== undefined) {
      return
    }
    const notice = this.noticeFor(agent.id, state)
    const message = {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: notice }],
      source: {
        kind: 'openspec-review-gate',
        form: 'notice',
        summary: 'Spec-review gate next action',
      },
    }
    try {
      agent.steer?.(message as never)
    } catch {
      // The turn-stopping listener never throws into the loop.
    }
  }

  dispose(): void {
    this.#disposed = true
    this.#bindings.clear()
    this.#specFlow.clear()
    this.#modes.clear()
    this.#pendingReviewer.clear()
    this.#activeReviewer.clear()
    this.#reviewerParent.clear()
    this.#reviewerTool.clear()
    this.#reviewDone.clear()
    this.#failedTools.clear()
  }

  archiveChange(change: string): void {
    const affected: string[] = []
    for (const [sessionId, binding] of [...this.#bindings.entries()]) {
      if (binding.change === change) {
        affected.push(sessionId)
        this.#bindings.delete(sessionId)
      }
    }
    for (const sessionId of affected) {
      this.#pendingReviewer.delete(sessionId)
      this.#reviewDone.delete(sessionId)
      this.#failedTools.delete(sessionId)
      const childId = this.#activeReviewer.get(sessionId)
      if (childId !== undefined) this.#reviewerParent.delete(childId)
      this.#activeReviewer.delete(sessionId)
    }
    this.overlays.clearChange(change)
  }
}

function listActiveChanges(workspace: string): string[] {
  try {
    const dir = join(workspace, 'openspec', 'changes')
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, '.openspec.yaml')))
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

function hasToolCall(chunk: GateChunk): boolean {
  return (
    (chunk.type === 'block-start' && chunk.blockType === 'tool-call') ||
    chunk.type === 'tool-call-delta' ||
    (chunk.type === 'block-end' && chunk.block?.type === 'tool-call')
  )
}

function chunksText(chunks: readonly GateChunk[]): string {
  const deltas = chunks
    .filter((chunk) => chunk.type === 'text-delta' && typeof chunk.text === 'string')
    .map((chunk) => chunk.text as string)
    .join('')
  if (deltas !== '') return deltas
  return chunks
    .filter(
      (chunk) =>
        chunk.type === 'block-end' &&
        chunk.block?.type === 'text' &&
        typeof chunk.block.text === 'string',
    )
    .map((chunk) => chunk.block?.text ?? '')
    .join('')
}

function syntheticTextChunks(text: string): GateChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: 'completed' } },
  ]
}

function filterToolChunks<T extends GateChunk>(chunks: readonly T[]): T[] {
  const indices = new Set<number>()
  for (const chunk of chunks) {
    if (hasToolCall(chunk) && typeof chunk.index === 'number') indices.add(chunk.index)
    if (chunk.type === 'tool-call-delta' && typeof chunk.index === 'number')
      indices.add(chunk.index)
  }
  const ordered = [...indices].sort((left, right) => left - right)
  const remap = new Map(ordered.map((value, index) => [value, index]))
  const out: T[] = []
  for (const chunk of chunks) {
    if (chunk.type === 'usage' || chunk.type === 'finish') {
      out.push(chunk)
      continue
    }
    if (typeof chunk.index !== 'number' || !remap.has(chunk.index)) continue
    out.push({ ...chunk, index: remap.get(chunk.index) })
  }
  return out
}
