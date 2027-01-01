import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Placement } from '../../lib/cluster.js'
import type { BindingConfig, ProviderKind } from '../../lib/config.js'
import { OpenspecIssuesEngine } from '../../lib/engine.js'
import {
  type CommentInput,
  type LabelTarget,
  ProviderError,
  type PullRequestInput,
  type RemoteRef,
} from '../../lib/provider-contract.js'
import { StateStore, type WorkItemRecord } from '../../lib/store.js'
import { FakeSessions, FakeTracker } from '../support/fake.js'

export type FailureMode = 'unknown-after' | 'unknown-before' | 'definite'

export interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}

export function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function failure(mode: FailureMode, message: string): never {
  if (mode === 'definite') throw new ProviderError('forbidden', message, true)
  throw new ProviderError('network', message, false)
}

export class ScriptedTracker extends FakeTracker {
  upsertCalls = 0
  setLabelCalls = 0
  ensurePullCalls = 0
  artifactCalls = 0
  findArtifactCalls = 0
  readonly upsertFailures: FailureMode[] = []
  readonly setLabelFailures: FailureMode[] = []
  readonly ensurePullFailures: FailureMode[] = []
  readonly artifactFailures: FailureMode[] = []
  readonly artifacts = new Map<
    string,
    {
      readonly id: string
      readonly url: string
      readonly target: LabelTarget
      readonly name: string
      readonly mediaType: string
      readonly bytes: Uint8Array
      readonly marker: string
    }
  >()
  beforeUpsertComment: ((input: CommentInput) => Promise<void> | void) | undefined
  beforeSetLabel:
    | ((target: LabelTarget, label: string, present: boolean) => Promise<void> | void)
    | undefined
  beforeEnsurePull: ((input: PullRequestInput) => Promise<void> | void) | undefined
  beforeArtifact: ((name: string) => Promise<void> | void) | undefined
  beforeList: ((since?: string) => Promise<void> | void) | undefined
  beforeObserve: ((number: number) => Promise<void> | void) | undefined
  beforeObservePull: ((number: number) => Promise<void> | void) | undefined

  constructor(kind: ProviderKind, options: { readonly artifacts?: boolean } = {}) {
    super(kind)
    if (options.artifacts === true) {
      const capabilities = this.capabilities as { artifacts: boolean; htmlArtifacts: boolean }
      capabilities.artifacts = true
      capabilities.htmlArtifacts = true
    }
  }

  override async listCandidateIssues(
    binding: BindingConfig,
    since?: string,
  ): Promise<Awaited<ReturnType<FakeTracker['listCandidateIssues']>>> {
    if (this.beforeList !== undefined) await this.beforeList(since)
    return await super.listCandidateIssues(binding, since)
  }

  override async observeIssue(
    binding: BindingConfig,
    number: number,
  ): Promise<Awaited<ReturnType<FakeTracker['observeIssue']>>> {
    if (this.beforeObserve !== undefined) await this.beforeObserve(number)
    return await super.observeIssue(binding, number)
  }

  override async observePullRequest(
    binding: BindingConfig,
    number: number,
  ): Promise<Awaited<ReturnType<FakeTracker['observePullRequest']>>> {
    if (this.beforeObservePull !== undefined) await this.beforeObservePull(number)
    return await super.observePullRequest(binding, number)
  }

  override async upsertComment(binding: BindingConfig, input: CommentInput): Promise<RemoteRef> {
    this.upsertCalls += 1
    if (this.beforeUpsertComment !== undefined) await this.beforeUpsertComment(input)
    const mode = this.upsertFailures.shift()
    if (mode === 'unknown-before' || mode === 'definite') failure(mode, 'comment write failed')
    const result = await super.upsertComment(binding, input)
    if (mode === 'unknown-after') failure(mode, 'comment write outcome is unknown')
    return result
  }

  override async setLabel(
    binding: BindingConfig,
    target: LabelTarget,
    label: string,
    present: boolean,
  ): Promise<void> {
    this.setLabelCalls += 1
    if (this.beforeSetLabel !== undefined) await this.beforeSetLabel(target, label, present)
    const mode = this.setLabelFailures.shift()
    if (mode === 'unknown-before' || mode === 'definite') failure(mode, 'label write failed')
    await super.setLabel(binding, target, label, present)
    if (mode === 'unknown-after') failure(mode, 'label write outcome is unknown')
  }

  override async ensurePullRequest(
    binding: BindingConfig,
    input: PullRequestInput,
  ): Promise<Awaited<ReturnType<FakeTracker['ensurePullRequest']>>> {
    this.ensurePullCalls += 1
    if (this.beforeEnsurePull !== undefined) await this.beforeEnsurePull(input)
    const mode = this.ensurePullFailures.shift()
    if (mode === 'unknown-before' || mode === 'definite') failure(mode, 'pull request write failed')
    const result = await super.ensurePullRequest(binding, input)
    if (mode === 'unknown-after') failure(mode, 'pull request write outcome is unknown')
    return result
  }

  async publishArtifact(
    _binding: BindingConfig,
    target: LabelTarget,
    name: string,
    mediaType: string,
    bytes: Uint8Array,
    marker: string,
  ): Promise<RemoteRef> {
    this.artifactCalls += 1
    if (this.beforeArtifact !== undefined) await this.beforeArtifact(name)
    const mode = this.artifactFailures.shift()
    if (mode === 'unknown-before' || mode === 'definite') failure(mode, 'artifact write failed')
    const existing = this.artifacts.get(marker)
    if (existing !== undefined) return { id: existing.id, url: existing.url }
    const id = `artifact-${String(this.artifacts.size + 1)}`
    const record = {
      id,
      url: `https://tracker.test/artifacts/${id}`,
      target,
      name,
      mediaType,
      bytes: new Uint8Array(bytes),
      marker,
    }
    this.artifacts.set(marker, record)
    if (mode === 'unknown-after') failure(mode, 'artifact write outcome is unknown')
    return { id: record.id, url: record.url }
  }

  async findArtifact(
    _binding: BindingConfig,
    target: LabelTarget,
    marker: string,
    name: string,
    mediaType: string,
  ): Promise<RemoteRef | undefined> {
    this.findArtifactCalls += 1
    const existing = this.artifacts.get(marker)
    if (existing === undefined) return undefined
    if (
      existing.target.target !== target.target ||
      existing.target.number !== target.number ||
      existing.name !== name ||
      existing.mediaType !== mediaType
    ) {
      return undefined
    }
    return { id: existing.id, url: existing.url }
  }
}

export class ScriptedSessions extends FakeSessions {
  readonly ensureCalls: string[] = []
  readonly createdSessions: string[] = []
  readonly promptOutcomes: Array<'accepted' | 'refused' | 'unknown'> = []
  failNextEnsureAfterAdd = false
  beforeEnsure: ((input: { sessionId: string }) => Promise<void> | void) | undefined
  beforePrompt:
    | ((sessionId: string, requestId: string, text: string) => Promise<void> | void)
    | undefined

  override async ensure(input: { sessionId: string }): Promise<{ sessionId: string }> {
    this.ensureCalls.push(input.sessionId)
    if (this.beforeEnsure !== undefined) await this.beforeEnsure(input)
    const result = await super.ensure(
      input as {
        sessionId: string
        workspaceId?: string
        agentPreset?: string
        nodeId?: string
      },
    )
    if (!this.createdSessions.includes(input.sessionId)) this.createdSessions.push(input.sessionId)
    if (this.failNextEnsureAfterAdd) {
      this.failNextEnsureAfterAdd = false
      throw new Error('session create response was lost')
    }
    return result
  }

  override async prompt(
    sessionId: string,
    requestId: string,
    text: string,
    nodeId?: string,
  ): Promise<{ outcome: 'accepted' | 'refused' | 'unknown'; cursor?: number; code?: string }> {
    if (this.beforePrompt !== undefined) await this.beforePrompt(sessionId, requestId, text)
    this.prompts.push({ sessionId, requestId, text, ...(nodeId === undefined ? {} : { nodeId }) })
    const outcome = this.promptOutcomes.shift() ?? 'accepted'
    if (outcome === 'accepted') return { outcome: 'accepted', cursor: 0 }
    if (outcome === 'refused') return { outcome: 'refused', code: 'prompt-refused' }
    return { outcome: 'unknown', code: 'delivery-unknown' }
  }
}

export function makeBinding(
  kind: ProviderKind,
  overrides: Partial<BindingConfig> = {},
): BindingConfig {
  return {
    id: overrides.id ?? 'main',
    provider: kind,
    server: overrides.server ?? `${kind}.test`,
    scope: overrides.scope ?? 'owner/repo',
    nodeId: overrides.nodeId ?? 'local',
    workspaceId: overrides.workspaceId ?? 'ws-1',
    targetBranch: overrides.targetBranch ?? 'main',
    agentPreset: overrides.agentPreset ?? 'openspec-issues',
    credentialRef: overrides.credentialRef ?? 'bot',
    maintainers: overrides.maintainers ?? ['owner'],
  }
}

export interface LaneSetup {
  readonly dir: string
  readonly store: StateStore
  readonly tracker: ScriptedTracker
  readonly sessions: ScriptedSessions
  readonly engine: OpenspecIssuesEngine
  readonly binding: BindingConfig
}

export function setupLane(
  options: {
    readonly kind?: ProviderKind
    readonly binding?: Partial<BindingConfig>
    readonly artifacts?: boolean
    readonly assertCurrent?: () => void
    readonly now?: () => string
    readonly maxActiveItems?: number
    readonly placement?: Placement
  } = {},
): LaneSetup {
  const kind = options.kind ?? 'github'
  const binding = makeBinding(kind, options.binding)
  const dir = mkdtempSync(join(tmpdir(), 'openspec-lane5-'))
  const store = new StateStore(join(dir, 'state.json'))
  const tracker = new ScriptedTracker(kind, { artifacts: options.artifacts === true })
  const sessions = new ScriptedSessions()
  const engine = new OpenspecIssuesEngine({
    store,
    adapters: new Map([[kind, tracker]]),
    bindings: [binding],
    sessions,
    coordinatorId: 'openspec-issues',
    ...(options.maxActiveItems === undefined ? {} : { maxActiveItems: options.maxActiveItems }),
    ...(options.placement === undefined ? {} : { placement: options.placement }),
    ...(options.assertCurrent === undefined ? {} : { assertCurrent: options.assertCurrent }),
    ...(options.now === undefined ? {} : { now: options.now }),
  })
  return { dir, store, tracker, sessions, engine, binding }
}

export async function observe(
  engine: OpenspecIssuesEngine,
  tracker: Pick<ScriptedTracker, 'observeIssue'>,
  binding: BindingConfig,
  issueNumber = 1,
): Promise<void> {
  await engine.processIssue(binding, await tracker.observeIssue(binding, issueNumber))
}

export async function finishTurn(
  sessions: FakeSessions,
  engine: OpenspecIssuesEngine,
  sessionId: string,
  index = -1,
): Promise<void> {
  const prompt = index < 0 ? sessions.prompts.at(index) : sessions.prompts[index]
  if (prompt !== undefined) sessions.complete(sessionId, prompt.requestId)
  await engine.syncActiveSessions()
}

export function items(store: StateStore): WorkItemRecord[] {
  return Object.values(store.read().items)
}

export function onlyItem(store: StateStore): WorkItemRecord {
  const list = items(store)
  if (list.length !== 1 || list[0] === undefined) throw new Error('expected exactly one work item')
  return list[0]
}

/** Test-facing publish wrapper that binds the call to the item's current job. */
export async function publish(
  engine: OpenspecIssuesEngine,
  store: StateStore,
  sessionId: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const item = items(store).find((entry) => entry.sessionId === sessionId)
  const jobId = item?.job?.id
  return await engine.publish(sessionId, {
    ...args,
    ...(jobId === undefined ? {} : { jobId }),
  })
}
