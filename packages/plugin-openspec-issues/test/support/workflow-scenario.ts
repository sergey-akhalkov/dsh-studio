import { join } from 'node:path'
import type { BindingConfig, ProviderKind } from '../../lib/config.js'
import { OpenspecIssuesEngine } from '../../lib/engine.js'
import { StateStore, type WorkItemRecord } from '../../lib/store.js'
import { isCurrentPlanMerged, isImplementationMerged } from '../../lib/workflow.js'
import { onlyItem, publish as publishViaEngine, setupLane } from '../host/helpers.js'

export type GateVerdict = 'PASS' | 'findings'

export interface PublishResult {
  readonly published: boolean
  readonly number?: number
  readonly reason?: string
}

interface RoleTurn {
  readonly role: 'reviewer' | 'worker'
  readonly sessionId: string
  readonly action: string
}

/**
 * Test-only model of the existing OpenSpec workflow gates. The engine owns
 * only durable orchestration, so this driver records reviewer/worker facts
 * and calls the publication gateway only after the matching skill gate passes.
 */
export class WorkflowScenario {
  readonly kind: ProviderKind
  readonly dir: string
  readonly stateFile: string
  readonly binding: BindingConfig
  readonly tracker: ReturnType<typeof setupLane>['tracker']
  readonly sessions: ReturnType<typeof setupLane>['sessions']
  readonly reviewerSessionId = 'role-session-reviewer'
  readonly workerSessionId = 'role-session-worker'
  readonly roleTurns: RoleTurn[] = []
  store: StateStore
  engine: OpenspecIssuesEngine
  #planRevision = 1
  #specReview: { readonly revision: number; readonly verdict: 'missing' | GateVerdict } = {
    revision: 0,
    verdict: 'missing',
  }
  #admission: { readonly planRevision: number; readonly current: boolean } | undefined
  #branch: { readonly planRevision: number; readonly fresh: boolean } | undefined
  #codeRevision = 1
  #checks: { readonly revision: number; readonly passed: boolean } | undefined
  #integrationReview: { readonly revision: number; readonly passed: boolean } | undefined
  #releaseVerified = false
  readonly #completedPrompts = new Set<object>()

  constructor(kind: ProviderKind) {
    const lane = setupLane({ kind })
    this.kind = kind
    this.dir = lane.dir
    this.stateFile = join(lane.dir, 'state.json')
    this.binding = lane.binding
    this.tracker = lane.tracker
    this.sessions = lane.sessions
    this.store = lane.store
    this.engine = lane.engine
    this.sessions.existing.add(this.reviewerSessionId)
    this.sessions.existing.add(this.workerSessionId)
  }

  item(): WorkItemRecord {
    return onlyItem(this.store)
  }

  leadSessionId(): string {
    return this.item().sessionId
  }

  issueLabels(): readonly string[] {
    return this.tracker.issues.get(1)?.labels ?? []
  }

  get planRevision(): number {
    return this.#planRevision
  }

  get codeRevision(): number {
    return this.#codeRevision
  }

  hasCurrentSpecPass(): boolean {
    return this.#specReview.verdict === 'PASS' && this.#specReview.revision === this.#planRevision
  }

  recordSpecReview(verdict: GateVerdict): void {
    this.#specReview = { revision: this.#planRevision, verdict }
    this.#roleTurn('reviewer', `spec-review:${verdict}`)
  }

  editPlan(): void {
    this.#planRevision += 1
    this.#roleTurn('worker', 'plan-edit')
  }

  admitImplementation(): void {
    this.#admission = { planRevision: this.#planRevision, current: true }
    this.#roleTurn('reviewer', 'implementation-admission')
  }

  hasCurrentAdmission(): boolean {
    return this.#admission?.current === true && this.#admission.planRevision === this.#planRevision
  }

  freshBranch(): void {
    this.#branch = { planRevision: this.#planRevision, fresh: true }
    this.#roleTurn('worker', 'fresh-branch')
  }

  hasFreshBranch(): boolean {
    return this.#branch?.fresh === true && this.#branch.planRevision === this.#planRevision
  }

  changeCode(): void {
    this.#codeRevision += 1
    this.#roleTurn('worker', 'code-change')
  }

  recordChecks(passed = true): void {
    this.#checks = { revision: this.#codeRevision, passed }
    this.#roleTurn('worker', `checks:${String(passed)}`)
  }

  recordIntegrationReview(passed = true): void {
    this.#integrationReview = { revision: this.#codeRevision, passed }
    this.#roleTurn('reviewer', `integration-review:${String(passed)}`)
  }

  checksCurrent(): boolean {
    return this.#checks?.passed === true && this.#checks.revision === this.#codeRevision
  }

  integrationReviewCurrent(): boolean {
    return (
      this.#integrationReview?.passed === true &&
      this.#integrationReview.revision === this.#codeRevision
    )
  }

  verifyRelease(): void {
    this.#releaseVerified = true
  }

  hasVerifiedRelease(): boolean {
    return this.#releaseVerified
  }

  #roleTurn(role: 'reviewer' | 'worker', action: string): void {
    this.roleTurns.push({
      role,
      sessionId: role === 'reviewer' ? this.reviewerSessionId : this.workerSessionId,
      action,
    })
  }

  implementationGateFailure(): string | undefined {
    if (!isCurrentPlanMerged(this.item(), this.binding.targetBranch)) {
      return 'current-plan-not-merged'
    }
    if (!this.hasCurrentAdmission()) return 'review-admission-missing'
    if (!this.hasFreshBranch()) return 'branch-not-fresh'
    if (!this.checksCurrent()) return 'checks-stale'
    if (!this.integrationReviewCurrent()) return 'integration-review-stale'
    return undefined
  }

  archiveGateFailure(): string | undefined {
    if (!isImplementationMerged(this.item(), this.binding.targetBranch)) {
      return 'implementation-merge-unverified'
    }
    if (!this.hasVerifiedRelease()) return 'release-evidence-missing'
    return undefined
  }

  async observe(): Promise<void> {
    await this.engine.processIssue(this.binding, await this.tracker.observeIssue(this.binding, 1))
  }

  async observePull(number: number): Promise<void> {
    await this.engine.processPull(
      this.binding,
      await this.tracker.observePullRequest(this.binding, number),
    )
  }

  async scan(): Promise<void> {
    await this.observe()
    for (const item of Object.values(this.store.read().items)) {
      for (const number of new Set(item.prs.map((pr) => pr.number))) {
        await this.observePull(number)
      }
    }
  }

  async publish(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    return await publishViaEngine(this.engine, this.store, this.leadSessionId(), args)
  }

  async publishExplore(body: string): Promise<void> {
    await this.publish({ op: 'summary', body })
    await this.publish({ op: 'reportPublished' })
  }

  async answer(body: string, operationId: string): Promise<void> {
    await this.publish({ op: 'answer', body, operationId })
  }

  async ask(question: string, operationId: string): Promise<void> {
    await this.publish({ op: 'ask', question, operationId })
  }

  async park(reason: string): Promise<void> {
    await this.publish({ op: 'park', reason })
  }

  async ensurePlanPr(title: string, body: string): Promise<PublishResult> {
    if (!this.hasCurrentSpecPass()) return { published: false, reason: 'spec-review-not-current' }
    const result = await this.publish({ op: 'ensurePr', title, body })
    return { published: true, number: Number(result.number) }
  }

  async reportPlanPublished(): Promise<PublishResult> {
    if (!this.hasCurrentSpecPass()) return { published: false, reason: 'spec-review-not-current' }
    await this.publish({ op: 'reportPublished' })
    return { published: true }
  }

  async publishPlan(title: string, body: string): Promise<PublishResult> {
    const ensured = await this.ensurePlanPr(title, body)
    if (!ensured.published) return ensured
    const reported = await this.reportPlanPublished()
    if (!reported.published) return reported
    return ensured
  }

  async ensureImplementationPr(title: string, body: string): Promise<PublishResult> {
    const failure = this.implementationGateFailure()
    if (failure !== undefined) return { published: false, reason: failure }
    const result = await this.publish({ op: 'ensurePr', title, body })
    return { published: true, number: Number(result.number) }
  }

  async reportImplementationPublished(): Promise<PublishResult> {
    const failure = this.implementationGateFailure()
    if (failure !== undefined) return { published: false, reason: failure }
    await this.publish({ op: 'reportPublished' })
    return { published: true }
  }

  async publishImplementation(title: string, body: string): Promise<PublishResult> {
    const ensured = await this.ensureImplementationPr(title, body)
    if (!ensured.published) return ensured
    const reported = await this.reportImplementationPublished()
    if (!reported.published) return reported
    return ensured
  }

  async publishArchive(title: string, body: string): Promise<PublishResult> {
    const failure = this.archiveGateFailure()
    if (failure !== undefined) return { published: false, reason: failure }
    const result = await this.publish({ op: 'ensurePr', title, body })
    await this.publish({ op: 'reportPublished' })
    return { published: true, number: Number(result.number) }
  }

  async finishTurn(): Promise<void> {
    const sessionId = this.leadSessionId()
    const prompt = this.sessions.prompts.filter((entry) => entry.sessionId === sessionId).at(-1)
    if (prompt === undefined) throw new Error('no lead prompt to complete')
    if (!this.#completedPrompts.has(prompt)) {
      this.sessions.complete(sessionId, prompt.requestId)
      this.#completedPrompts.add(prompt)
    }
    await this.engine.syncActiveSessions()
  }

  restart(): {
    readonly previousEngine: OpenspecIssuesEngine
    readonly previousStore: StateStore
  } {
    const previousEngine = this.engine
    const previousStore = this.store
    this.store = new StateStore(this.stateFile)
    this.engine = new OpenspecIssuesEngine({
      store: this.store,
      adapters: new Map([[this.kind, this.tracker]]),
      bindings: [this.binding],
      sessions: this.sessions,
      coordinatorId: 'openspec-issues',
    })
    return { previousEngine, previousStore }
  }
}
