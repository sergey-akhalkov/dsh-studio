import { generateKeyPairSync, sign as signMessage, verify as verifySignature } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import {
  type AdapterPromptContentPart,
  type AdapterResourceSlot,
  type AdapterSession,
  type AdapterSessionController,
  type AdapterSessionCreateRequest,
  type AdapterSessionEvent,
  type AdapterSessionSummary,
  type AdapterSessions,
  applyOwnerTrustCommand,
  bootstrapOwnerTrust,
  canonicalOwnerProofMessage,
  emptyOwnerTrustState,
  InteractionAuthority,
  type InteractionRecord,
  interactionDecisionBinding,
  NodeAdapter,
  NodeEventQueue,
  type OwnerAuthorityConfig,
  type OwnerDeviceRegistration,
  type OwnerProof,
  type OwnerProofBinding,
  type OwnerProofVerifier,
  type OwnerTrustState,
  ownerTrustCommandBinding,
} from '@dsh-studio/mesh-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type WorkerAttentionRequest,
  type WorkerBudgetMeterInfo,
  type WorkerOwnerTrustProvider,
  type WorkerOwnerTrustSnapshot,
  type WorkerResultReference,
  WorkerSupervisor,
  type WorkerSupervisorOptions,
  type WorkerTaskRequest,
  type WorkerWorkspace,
  type WorkerWorkspaceGit,
  type WorkspaceCheckout,
  type WorkspaceCheckoutRequest,
  type WorkspaceResultRequest,
} from '../../src/host/worker.js'

const fixtureRoots: string[] = []

afterEach(() => {
  const base = resolve('.tmp')
  const targets = fixtureRoots.splice(0)
  for (const target of targets) {
    const resolved = resolve(target)
    const rel = relative(base, resolved)
    if (
      rel !== '' &&
      !rel.startsWith('..') &&
      !rel.startsWith(sep) &&
      rel.includes('remote-agents-worker-')
    ) {
      rmSync(resolved, { recursive: true, force: true })
    }
  }
})

class FakeSession implements AdapterSession {
  readonly header: AdapterSession['header']
  readonly events: AdapterSessionEvent[] = []
  constructor(
    readonly id: string,
    cwd?: string,
  ) {
    this.header = cwd === undefined ? {} : { cwd }
  }
  snapshotEvents(): readonly AdapterSessionEvent[] {
    return this.events
  }
}

class FakeSessions implements AdapterSessions {
  readonly map = new Map<string, FakeSession>()
  flushResult = true
  get(sessionId: string): AdapterSession | undefined {
    return this.map.get(sessionId)
  }
  async flush(_session: AdapterSession): Promise<boolean> {
    return this.flushResult
  }
}

class FakeController implements AdapterSessionController {
  rows: AdapterSessionSummary[] = []
  created: AdapterSessionCreateRequest[] = []
  prompts: { requestId: string; sessionId: string; text: string }[] = []
  cancels: string[] = []
  createCalls = 0
  cancelCalls = 0
  cancelNotAttached = false
  failCreateAfterCreate = false
  constructor(private readonly sessions: FakeSessions) {}
  async list(): Promise<{ items: AdapterSessionSummary[] }> {
    return { items: this.rows }
  }
  async prompt(request: {
    requestId: string
    sessionId: string
    mode: 'queue'
    content: readonly AdapterPromptContentPart[]
  }): Promise<{ accepted: true }> {
    this.prompts.push({
      requestId: request.requestId,
      sessionId: request.sessionId,
      text: request.content
        .filter(
          (part): part is Extract<AdapterPromptContentPart, { type: 'text' }> =>
            part.type === 'text',
        )
        .map((part) => part.text)
        .join(''),
    })
    return { accepted: true }
  }
  cancel(request: { sessionId: string }): { accepted: true } {
    this.cancelCalls += 1
    if (this.cancelNotAttached || !this.sessions.map.has(request.sessionId)) {
      throw { code: 'session/not-found', message: 'session not found (not attached)' }
    }
    this.cancels.push(request.sessionId)
    return { accepted: true }
  }
  async create(request: AdapterSessionCreateRequest): Promise<{ sessionId: string }> {
    this.createCalls += 1
    const sessionId = request.sessionId ?? `generated-${this.createCalls}`
    this.created.push({ ...request, sessionId })
    this.sessions.map.set(sessionId, new FakeSession(sessionId, request.cwd))
    this.rows.push({ sessionId, running: true, updatedAt: 1 })
    if (this.failCreateAfterCreate) {
      this.failCreateAfterCreate = false
      throw new Error('connection lost after create')
    }
    return { sessionId }
  }
}

class FakeWorkspaceGit implements WorkerWorkspaceGit {
  readonly prepareCalls: WorkspaceCheckoutRequest[] = []
  readonly collectCalls: WorkspaceResultRequest[] = []
  readonly cleanupCalls: { taskId: string; attemptId: string; cwd: string }[] = []
  constructor(private readonly worktreesRoot: string) {}
  prepare(request: WorkspaceCheckoutRequest): WorkspaceCheckout {
    this.prepareCalls.push({ ...request })
    const cwd = join(this.worktreesRoot, `${request.taskId}-${request.attemptId}`)
    mkdirSync(cwd, { recursive: true })
    return {
      cwd,
      commit: request.commit,
      ...(request.branch === undefined ? {} : { branch: `${request.branch}/${request.attemptId}` }),
    }
  }
  collect(request: WorkspaceResultRequest): readonly WorkerResultReference[] {
    this.collectCalls.push(request)
    const references: WorkerResultReference[] = [{ kind: 'commit', value: request.checkout.commit }]
    if (request.checkout.branch !== undefined) {
      references.push({ kind: 'branch', value: request.checkout.branch })
    }
    return references
  }
  cleanup(request: { taskId: string; attemptId: string; cwd: string }): void {
    this.cleanupCalls.push({ ...request })
  }
}

const ownerConfig: OwnerAuthorityConfig = {
  clusterId: 'cluster-1',
  rpId: 'dsh.local',
  origin: 'https://dsh.local',
}

const ownerVerifier: OwnerProofVerifier = {
  verify: (proof, message, device) =>
    verifySignature(
      null,
      Buffer.from(message),
      device.publicKey,
      Buffer.from(proof.signature, 'base64url'),
    ),
}

interface TestOwner {
  readonly publicKey: string
  readonly sign: (message: string) => string
}

function makeOwner(): TestOwner {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    sign: (message) => signMessage(null, Buffer.from(message), privateKey).toString('base64url'),
  }
}

function ownerRegistration(owner: TestOwner, credentialId = 'cred-1'): OwnerDeviceRegistration {
  return {
    credentialId,
    publicKey: owner.publicKey,
    rpId: ownerConfig.rpId,
    origin: ownerConfig.origin,
    userVerified: true,
  }
}

function trustFor(owner: TestOwner): OwnerTrustState {
  return bootstrapOwnerTrust(
    emptyOwnerTrustState(ownerConfig.clusterId),
    ownerConfig,
    ownerRegistration(owner),
    { hasOwnerUi: true, nodeRole: 'worker' },
    { localConfirmation: true, now: 1000 },
  )
}

function makeProof(
  owner: TestOwner,
  credentialId: string,
  binding: OwnerProofBinding,
  proofId: string,
  times: { readonly issuedAt: number; readonly expiresAt: number },
): OwnerProof {
  const unsigned: OwnerProof = {
    version: 1,
    proofId,
    nonce: `nonce-${proofId}`,
    credentialId,
    ...binding,
    issuedAt: times.issuedAt,
    expiresAt: times.expiresAt,
    userVerified: true,
    signature: '',
  }
  return { ...unsigned, signature: owner.sign(canonicalOwnerProofMessage(unsigned)) }
}

function freshConfirmation(trust: OwnerTrustState, now: number) {
  return { revision: trust.revision, confirmedAt: now - 100 }
}

async function revokeOwnerCredential(
  owner: TestOwner,
  trust: OwnerTrustState,
  now: number,
  proofId: string,
): Promise<OwnerTrustState> {
  const proof = makeProof(
    owner,
    'cred-1',
    ownerTrustCommandBinding({
      clusterId: ownerConfig.clusterId,
      kind: 'owner.remove',
      targetNode: 'worker-a',
      credentialId: 'cred-1',
    }),
    proofId,
    { issuedAt: now - 100, expiresAt: now + 1000 },
  )
  return await applyOwnerTrustCommand(
    trust,
    {
      clusterId: ownerConfig.clusterId,
      kind: 'owner.remove',
      targetNode: 'worker-a',
      credentialId: 'cred-1',
      proof,
    },
    ownerConfig,
    ownerVerifier,
  )
}

function approvalProof(
  owner: TestOwner,
  record: InteractionRecord,
  value: unknown,
  proofId: string,
  now: number,
  target = 'worker-a',
): OwnerProof {
  return makeProof(owner, 'cred-1', interactionDecisionBinding(record, value, target), proofId, {
    issuedAt: now - 100,
    expiresAt: now + 1000,
  })
}

interface HarnessOptions {
  readonly nodeId?: string
  readonly maxConcurrentRuns?: number
  readonly defaultTimeBudgetMs?: number
  readonly defaultCostBudget?: number
  readonly maxTimeBudgetMs?: number
  readonly maxCostBudget?: number
  readonly maxQueueEntries?: number
  readonly maxQueueBytes?: number
  readonly reserveBytesPerEvent?: number
  readonly workspaces?: readonly WorkerWorkspace[]
  readonly allowedWorkspaceRoots?: readonly string[]
  readonly resourceSlots?: readonly AdapterResourceSlot[]
  readonly budgetSweepIntervalMs?: number
  readonly ownerTrustProvider?: WorkerOwnerTrustProvider
  readonly withGit?: boolean
}

class Harness {
  readonly root: string
  readonly workspaceRoot: string
  readonly worktreesRoot: string
  readonly nodeId: string
  readonly statePath: string
  readonly adapterStatePath: string
  readonly queueStatePath: string
  readonly interactionStatePath: string
  readonly controller: FakeController
  readonly sessions: FakeSessions
  readonly git: FakeWorkspaceGit | undefined
  readonly workspaces: readonly WorkerWorkspace[]
  readonly allowedRoots: readonly string[]
  readonly maxQueueEntries: number
  readonly maxQueueBytes: number
  readonly reserveBytesPerEvent: number
  events: NodeEventQueue
  interactions: InteractionAuthority
  adapter: NodeAdapter
  supervisor: WorkerSupervisor
  now = 10_000
  cost = 0
  readonly meterCalls: WorkerBudgetMeterInfo[] = []
  private readonly options: HarnessOptions

  constructor(options: HarnessOptions = {}) {
    this.options = options
    const base = resolve('.tmp')
    mkdirSync(base, { recursive: true })
    this.root = mkdtempSync(join(base, 'remote-agents-worker-'))
    fixtureRoots.push(this.root)
    this.nodeId = options.nodeId ?? 'worker-a'
    this.workspaceRoot = join(this.root, 'workspace')
    this.worktreesRoot = join(this.root, 'worktrees')
    mkdirSync(this.workspaceRoot, { recursive: true })
    mkdirSync(this.worktreesRoot, { recursive: true })
    this.workspaces = options.workspaces ?? [
      { id: 'project', title: 'Project', path: this.workspaceRoot },
    ]
    this.allowedRoots = options.allowedWorkspaceRoots ?? [resolve(this.root)]
    this.statePath = join(this.root, 'supervisor.json')
    this.adapterStatePath = join(this.root, 'adapter.json')
    this.queueStatePath = join(this.root, 'queue.json')
    this.interactionStatePath = join(this.root, 'interactions.json')
    this.maxQueueEntries = options.maxQueueEntries ?? 128
    this.maxQueueBytes = options.maxQueueBytes ?? 1_000_000
    this.reserveBytesPerEvent = options.reserveBytesPerEvent ?? 4096
    this.sessions = new FakeSessions()
    this.controller = new FakeController(this.sessions)
    this.git = options.withGit === false ? undefined : new FakeWorkspaceGit(this.worktreesRoot)
    this.events = new NodeEventQueue({
      statePath: this.queueStatePath,
      maxEntries: this.maxQueueEntries,
      maxBytes: this.maxQueueBytes,
      reserveBytesPerEvent: this.reserveBytesPerEvent,
    })
    this.interactions = this.makeInteractions()
    this.adapter = this.makeAdapter()
    this.supervisor = this.makeSupervisor()
  }

  private makeInteractions(): InteractionAuthority {
    return new InteractionAuthority({
      nodeId: this.nodeId,
      statePath: this.interactionStatePath,
      ownerConfig,
      ownerVerifier,
      maxTrustStalenessMs: 1000,
    })
  }

  private makeAdapter(): NodeAdapter {
    return new NodeAdapter({
      nodeId: this.nodeId,
      label: this.nodeId,
      statePath: this.adapterStatePath,
      controller: this.controller,
      sessions: this.sessions,
      workspaces: this.workspaces.map((workspace) => ({
        id: workspace.id,
        title: workspace.title ?? workspace.id,
        path: workspace.path,
      })),
      allowedWorkspaceRoots: this.allowedRoots,
      presets: ['standard'],
      limits: { promptTimeoutMs: 5000 },
    })
  }

  private makeSupervisor(): WorkerSupervisor {
    const options: WorkerSupervisorOptions = {
      nodeId: this.nodeId,
      statePath: this.statePath,
      adapter: this.adapter,
      events: this.events,
      interactions: this.interactions,
      workspaces: this.workspaces,
      allowedWorkspaceRoots: this.allowedRoots,
      maxConcurrentRuns: this.options.maxConcurrentRuns ?? 8,
      defaultTimeBudgetMs: this.options.defaultTimeBudgetMs ?? 60_000,
      defaultCostBudget: this.options.defaultCostBudget ?? 1_000_000,
      clock: () => this.now,
      costMeter: (info) => {
        this.meterCalls.push(info)
        return this.cost
      },
      ...(this.options.maxTimeBudgetMs === undefined
        ? {}
        : { maxTimeBudgetMs: this.options.maxTimeBudgetMs }),
      ...(this.options.maxCostBudget === undefined
        ? {}
        : { maxCostBudget: this.options.maxCostBudget }),
      ...(this.options.resourceSlots === undefined
        ? {}
        : { resourceSlots: this.options.resourceSlots }),
      ...(this.options.budgetSweepIntervalMs === undefined
        ? {}
        : { budgetSweepIntervalMs: this.options.budgetSweepIntervalMs }),
      ...(this.options.ownerTrustProvider === undefined
        ? {}
        : { ownerTrustProvider: this.options.ownerTrustProvider }),
      ...(this.git === undefined ? {} : { workspaceGit: this.git }),
    }
    return new WorkerSupervisor(options)
  }

  /** Reload every durable primitive and supervisor from disk to simulate a worker restart. */
  restart(): void {
    this.events = new NodeEventQueue({
      statePath: this.queueStatePath,
      maxEntries: this.maxQueueEntries,
      maxBytes: this.maxQueueBytes,
      reserveBytesPerEvent: this.reserveBytesPerEvent,
    })
    this.interactions = this.makeInteractions()
    this.adapter = this.makeAdapter()
    this.supervisor = this.makeSupervisor()
  }
}

function taskRequest(overrides: Partial<WorkerTaskRequest> = {}): WorkerTaskRequest {
  const { workspacePath, ...rest } = overrides
  const base = {
    taskId: 'task-1',
    attemptId: 'attempt-1',
    leaderNodeId: 'lead-a',
    term: 1,
    epoch: 1,
    prompt: 'do the task',
  }
  return workspacePath === undefined
    ? { ...base, workspaceId: 'project', ...rest }
    : { ...base, workspacePath, ...rest }
}

function accepted(result: Awaited<ReturnType<WorkerSupervisor['admit']>>) {
  expect(result.accepted).toBe(true)
  if (!result.accepted) throw new Error(`${result.code}: ${result.message}`)
  return result.attempt
}

function openApproval(
  h: Harness,
  interactionId: string,
  overrides: Partial<WorkerAttentionRequest> = {},
): InteractionRecord {
  const result = h.supervisor.requestAttention({
    interactionId,
    taskId: 'task-1',
    attemptId: 'attempt-1',
    kind: 'approval',
    request: { tool: 'shell', command: 'build' },
    requestId: `request-${interactionId}`,
    toolCallId: `tool-${interactionId}`,
    expiresAt: h.now + 10_000,
    ...overrides,
  })
  expect(result.accepted).toBe(true)
  if (!result.accepted) throw new Error(`${result.code}: ${result.message}`)
  return result.interaction
}

describe('remote worker supervisor', () => {
  it('creates durable helper sessions, reuses them for prompts/follow-ups and survives restart', async () => {
    const h = new Harness()
    const first = accepted(await h.supervisor.admit(taskRequest()))
    expect(first.status).toBe('running')
    const sessionId = first.sessionId
    expect(sessionId).toBeTruthy()
    expect(h.controller.createCalls).toBe(1)
    expect(h.controller.prompts).toHaveLength(1)
    expect(h.controller.prompts[0]).toMatchObject({ sessionId, text: 'do the task' })

    const retried = accepted(await h.supervisor.admit(taskRequest()))
    expect(retried.sessionId).toBe(sessionId)
    expect(h.controller.createCalls).toBe(1)
    expect(h.controller.prompts).toHaveLength(1)

    const followUp = await h.supervisor.followUp({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      leaderNodeId: 'lead-a',
      term: 1,
      epoch: 1,
      requestId: 'follow-1',
      prompt: 'continue with the fix',
    })
    expect(followUp.ok).toBe(true)
    expect(h.controller.prompts).toHaveLength(2)
    expect(h.controller.prompts[1]).toMatchObject({ sessionId, text: 'continue with the fix' })

    const retriedFollowUp = await h.supervisor.followUp({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      leaderNodeId: 'lead-a',
      term: 1,
      epoch: 1,
      requestId: 'follow-1',
      prompt: 'continue with the fix',
    })
    expect(retriedFollowUp.ok).toBe(true)
    expect(h.controller.prompts).toHaveLength(2)

    await h.supervisor.followUp({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      leaderNodeId: 'lead-a',
      term: 1,
      epoch: 1,
      requestId: 'follow-2',
      prompt: 'second follow-up',
    })
    expect(h.controller.prompts).toHaveLength(3)

    const second = accepted(
      await h.supervisor.admit(
        taskRequest({ taskId: 'task-2', attemptId: 'attempt-2', prompt: 'second task' }),
      ),
    )
    const secondSession = second.sessionId
    expect(secondSession).toBeTruthy()
    expect(secondSession).not.toBe(sessionId)
    expect(h.controller.created).toHaveLength(2)

    const cancelled = await h.supervisor.cancel({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      leaderNodeId: 'lead-a',
      term: 1,
      epoch: 1,
    })
    expect(cancelled).toMatchObject({ acknowledged: true, stopped: true })
    expect(cancelled.result).toMatchObject({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      term: 1,
      epoch: 1,
      outcome: 'stopped',
      reason: 'cancelled',
    })
    expect(h.controller.cancels).toEqual([sessionId])
    expect(h.supervisor.attempt('task-2')?.status).toBe('running')
    const terminal = h.supervisor
      .pendingEventsForTask('task-1')
      .find((event) => event.kind === 'terminal')
    expect(terminal?.payload).toMatchObject({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      term: 1,
      epoch: 1,
      outcome: 'stopped',
      reason: 'cancelled',
    })

    h.restart()
    expect(h.supervisor.result('task-1')).toMatchObject({
      outcome: 'stopped',
      reason: 'cancelled',
    })
    const persisted = h.supervisor.attempt('task-2')
    expect(persisted?.sessionId).toBe(secondSession)
    expect(persisted?.status).toBe('running')
    const afterRestart = await h.supervisor.followUp({
      taskId: 'task-2',
      attemptId: 'attempt-2',
      leaderNodeId: 'lead-a',
      term: 1,
      epoch: 1,
      requestId: 'after-restart',
      prompt: 'continue after worker restart',
    })
    expect(afterRestart.ok).toBe(true)
    expect(h.controller.prompts.at(-1)).toMatchObject({
      sessionId: secondSession,
      text: 'continue after worker restart',
    })
    expect(h.controller.createCalls).toBe(2)
    expect(h.controller.cancels).toEqual([sessionId])
  })

  it('runs parallel tasks on different workers and refuses saturated or offline workers', async () => {
    const workerA = new Harness({ nodeId: 'worker-a', maxConcurrentRuns: 1 })
    const workerB = new Harness({ nodeId: 'worker-b', maxConcurrentRuns: 1 })
    const taskA = accepted(await workerA.supervisor.admit(taskRequest({ taskId: 'task-a' })))
    const taskB = accepted(
      await workerB.supervisor.admit(
        taskRequest({ taskId: 'task-b', attemptId: 'attempt-b', leaderNodeId: 'lead-b' }),
      ),
    )
    expect(taskA.sessionId).not.toBe(taskB.sessionId)
    expect(workerA.controller.prompts).toHaveLength(1)
    expect(workerB.controller.prompts).toHaveLength(1)

    const saturated = await workerA.supervisor.admit(taskRequest({ taskId: 'task-c' }))
    expect(saturated).toMatchObject({ accepted: false, code: 'saturated' })
    expect(workerA.supervisor.status()).toMatchObject({
      activeRuns: 1,
      availableRuns: 0,
      saturated: true,
    })

    workerA.supervisor.setOnline(false)
    const offline = await workerA.supervisor.admit(taskRequest({ taskId: 'task-d' }))
    expect(offline).toMatchObject({ accepted: false, code: 'worker-offline' })
    const offlineFollowUp = await workerA.supervisor.followUp({
      taskId: 'task-a',
      attemptId: 'attempt-1',
      leaderNodeId: 'lead-a',
      term: 1,
      epoch: 1,
      requestId: 'offline-follow',
      prompt: 'not delivered',
    })
    expect(offlineFollowUp).toMatchObject({ ok: false, code: 'worker-offline' })
    workerA.supervisor.setOnline(true)

    const finished = await workerA.supervisor.finishAttempt({
      taskId: 'task-a',
      attemptId: 'attempt-1',
      term: 1,
      epoch: 1,
      outcome: 'done',
    })
    expect(finished.ok).toBe(true)
    const afterRelease = accepted(await workerA.supervisor.admit(taskRequest({ taskId: 'task-d' })))
    expect(afterRelease.status).toBe('running')
    expect(workerA.controller.createCalls).toBe(2)

    workerB.supervisor.revoke()
    const revoked = await workerB.supervisor.admit(taskRequest({ taskId: 'task-e' }))
    expect(revoked).toMatchObject({ accepted: false, code: 'worker-revoked' })
    const revokedFollowUp = await workerB.supervisor.followUp({
      taskId: 'task-b',
      attemptId: 'attempt-b',
      leaderNodeId: 'lead-b',
      term: 1,
      epoch: 1,
      requestId: 'revoked-follow',
      prompt: 'not delivered',
    })
    expect(revokedFollowUp).toMatchObject({ ok: false, code: 'worker-revoked' })
    workerB.restart()
    expect(workerB.supervisor.status().revoked).toBe(true)
    expect(await workerB.supervisor.admit(taskRequest({ taskId: 'task-f' }))).toMatchObject({
      accepted: false,
      code: 'worker-revoked',
    })
    expect(
      await workerB.supervisor.reconcile({
        taskId: 'task-b',
        leaderNodeId: 'lead-b',
        term: 2,
        epoch: 1,
      }),
    ).toMatchObject({ ok: false, code: 'worker-revoked' })
  })

  it('enforces exclusive resource reservations until release', async () => {
    const h = new Harness({
      maxConcurrentRuns: 5,
      resourceSlots: [
        { id: 'build', capacity: 1 },
        { id: 'gpu', capacity: 2 },
      ],
    })
    accepted(await h.supervisor.admit(taskRequest({ taskId: 'task-build', resources: ['build'] })))
    const buildConflict = await h.supervisor.admit(
      taskRequest({ taskId: 'task-build-2', resources: ['build'] }),
    )
    expect(buildConflict).toMatchObject({ accepted: false, code: 'resource-busy' })
    expect(h.supervisor.attempt('task-build-2')).toBeUndefined()

    accepted(await h.supervisor.admit(taskRequest({ taskId: 'task-gpu-1', resources: ['gpu'] })))
    accepted(await h.supervisor.admit(taskRequest({ taskId: 'task-gpu-2', resources: ['gpu'] })))
    const gpuConflict = await h.supervisor.admit(
      taskRequest({ taskId: 'task-gpu-3', resources: ['gpu'] }),
    )
    expect(gpuConflict).toMatchObject({ accepted: false, code: 'resource-busy' })
    const unknownResource = await h.supervisor.admit(
      taskRequest({ taskId: 'task-unknown', resources: ['oven'] }),
    )
    expect(unknownResource).toMatchObject({ accepted: false, code: 'resource-unavailable' })
    expect(h.supervisor.status().resourceLocks).toEqual(
      expect.arrayContaining([
        { resource: 'build', taskId: 'task-build', attemptId: 'attempt-1' },
        { resource: 'gpu', taskId: 'task-gpu-1', attemptId: 'attempt-1' },
        { resource: 'gpu', taskId: 'task-gpu-2', attemptId: 'attempt-1' },
      ]),
    )

    const cancelled = await h.supervisor.cancel({
      taskId: 'task-build',
      attemptId: 'attempt-1',
      leaderNodeId: 'lead-a',
      term: 1,
      epoch: 1,
    })
    expect(cancelled.acknowledged).toBe(true)
    const retried = accepted(
      await h.supervisor.admit(taskRequest({ taskId: 'task-build-2', resources: ['build'] })),
    )
    expect(retried.status).toBe('running')
  })

  it('isolates repo tasks in per-task worktrees and returns commit/branch references', async () => {
    const h = new Harness()
    const first = accepted(
      await h.supervisor.admit(
        taskRequest({ taskId: 'task-1', repo: { commit: 'c0ffee', branch: 'feature' } }),
      ),
    )
    const second = accepted(
      await h.supervisor.admit(
        taskRequest({
          taskId: 'task-2',
          attemptId: 'attempt-2',
          repo: { commit: 'deadbeef', branch: 'other' },
        }),
      ),
    )
    expect(first.cwd).not.toBe(second.cwd)
    expect(first.cwd).not.toBe(h.workspaceRoot)
    expect(second.cwd).not.toBe(h.workspaceRoot)
    expect(existsSync(first.cwd)).toBe(true)
    expect(existsSync(second.cwd)).toBe(true)
    expect(h.git?.prepareCalls).toHaveLength(2)
    expect(h.git?.prepareCalls[0]).toMatchObject({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      workspaceId: 'project',
      workspacePath: resolve(h.workspaceRoot),
      commit: 'c0ffee',
      branch: 'feature',
    })
    expect(h.controller.created[0]?.cwd).toBe(first.cwd)
    expect(h.controller.created[1]?.cwd).toBe(second.cwd)
    expect(readdirSync(h.workspaceRoot)).toEqual([])
    writeFileSync(join(first.cwd, 'marker.txt'), 'task-1 only')
    expect(existsSync(join(second.cwd, 'marker.txt'))).toBe(false)

    const done = await h.supervisor.finishAttempt({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      term: 1,
      epoch: 1,
      outcome: 'done',
      reference: { summary: 'tests pass', patch: 'artifact://patch-1' },
    })
    expect(done.ok).toBe(true)
    if (!done.ok) throw new Error('expected finish')
    expect(done.result.reference).toEqual({ summary: 'tests pass', patch: 'artifact://patch-1' })
    expect(done.result.references).toEqual([
      { kind: 'commit', value: 'c0ffee' },
      { kind: 'branch', value: 'feature/attempt-1' },
    ])
    expect(h.git?.collectCalls).toHaveLength(1)
    expect(h.git?.collectCalls[0]?.checkout.cwd).toBe(first.cwd)
    expect(h.git?.cleanupCalls).toEqual([
      { taskId: 'task-1', attemptId: 'attempt-1', cwd: first.cwd },
    ])
    const terminal = h.supervisor
      .pendingEventsForTask('task-1')
      .find((event) => event.kind === 'terminal')
    expect(terminal?.payload).toMatchObject({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      term: 1,
      epoch: 1,
      outcome: 'done',
      result: {
        references: [
          { kind: 'commit', value: 'c0ffee' },
          { kind: 'branch', value: 'feature/attempt-1' },
        ],
      },
    })
    expect(h.supervisor.attempt('task-2')?.status).toBe('running')
  })

  it('refuses missing or disallowed workspaces without preparing files or sessions', async () => {
    const h = new Harness({ allowedWorkspaceRoots: [] as string[] })
    const outside = join(h.root, 'outside')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'keep.txt'), 'untouched')
    const restricted = new Harness({ allowedWorkspaceRoots: [] as string[] })
    const missingPath = join(restricted.workspaceRoot, 'missing-dir')

    const unknownWorkspace = await h.supervisor.admit(
      taskRequest({ taskId: 'task-unknown-ws', workspaceId: 'nope' }),
    )
    expect(unknownWorkspace).toMatchObject({ accepted: false, code: 'workspace-not-allowed' })
    const missingWorkspace = await restricted.supervisor.admit(
      taskRequest({ taskId: 'task-missing-ws', workspacePath: missingPath }),
    )
    expect(missingWorkspace).toMatchObject({ accepted: false, code: 'workspace-missing' })
    expect(existsSync(missingPath)).toBe(false)
    const disallowed = await restricted.supervisor.admit(
      taskRequest({ taskId: 'task-disallowed-ws', workspacePath: outside }),
    )
    expect(disallowed).toMatchObject({ accepted: false, code: 'workspace-not-allowed' })
    expect(readdirSync(outside)).toEqual(['keep.txt'])
    expect(h.git?.prepareCalls).toHaveLength(0)
    expect(restricted.git?.prepareCalls).toHaveLength(0)
    expect(restricted.controller.createCalls).toBe(0)
    expect(h.controller.createCalls).toBe(0)
    expect(h.supervisor.attempt('task-unknown-ws')).toBeUndefined()
    expect(h.supervisor.pendingEvents()).toEqual([])

    const noGit = new Harness({ withGit: false })
    const repoTask = await noGit.supervisor.admit(
      taskRequest({ taskId: 'task-no-git', repo: { commit: 'c0ffee' } }),
    )
    expect(repoTask).toMatchObject({ accepted: false, code: 'workspace-git-unavailable' })
    expect(noGit.controller.createCalls).toBe(0)
  })

  it('keeps attempts immutable and rejects conflicting retries', async () => {
    const h = new Harness()
    const original = accepted(await h.supervisor.admit(taskRequest()))
    const conflict = await h.supervisor.admit(
      taskRequest({ taskId: 'task-1', attemptId: 'attempt-1', prompt: 'mutated prompt' }),
    )
    expect(conflict).toMatchObject({ accepted: false, code: 'attempt-conflict' })
    const otherAttempt = await h.supervisor.admit(
      taskRequest({ taskId: 'task-1', attemptId: 'attempt-2' }),
    )
    expect(otherAttempt).toMatchObject({ accepted: false, code: 'attempt-conflict' })
    expect(h.supervisor.attempt('task-1')).toMatchObject({
      attemptId: 'attempt-1',
      sessionId: original.sessionId,
      cwd: original.cwd,
      status: 'running',
    })
    expect(h.controller.createCalls).toBe(1)
    expect(h.controller.prompts).toHaveLength(1)
  })

  it('enforces time budgets offline and lets the next leader read the terminal outcome', async () => {
    const h = new Harness()
    const admitted = accepted(
      await h.supervisor.admit(
        taskRequest({ taskId: 'task-1', timeBudgetMs: 1000, costBudget: 10_000 }),
      ),
    )
    expect(admitted.deadlineAt).toBe(h.now + 1000)
    h.supervisor.setOnline(false)
    h.now += 999
    expect(await h.supervisor.sweep()).toEqual([])
    h.now += 1
    const enforced = await h.supervisor.sweep()
    expect(enforced).toHaveLength(1)
    expect(enforced[0]).toMatchObject({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      reason: 'time-budget',
      stopAcknowledged: true,
    })
    expect(enforced[0]?.result).toMatchObject({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      term: 1,
      epoch: 1,
      outcome: 'stopped',
      reason: 'time-budget',
    })
    expect(h.controller.cancels).toEqual([admitted.sessionId])
    expect(await h.supervisor.sweep()).toEqual([])
    expect(h.controller.cancels).toHaveLength(1)
    expect(h.supervisor.attempt('task-1')).toMatchObject({ status: 'stopped' })
    const terminal = h.supervisor
      .pendingEventsForTask('task-1')
      .find((event) => event.kind === 'terminal')
    expect(terminal?.payload).toMatchObject({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      term: 1,
      epoch: 1,
      outcome: 'stopped',
      reason: 'time-budget',
    })

    const offlineReconcile = await h.supervisor.reconcile({
      taskId: 'task-1',
      leaderNodeId: 'lead-b',
      term: 2,
      epoch: 1,
    })
    expect(offlineReconcile).toMatchObject({ ok: false, code: 'worker-offline' })
    h.supervisor.setOnline(true)
    const reconciled = await h.supervisor.reconcile({
      taskId: 'task-1',
      leaderNodeId: 'lead-b',
      term: 2,
      epoch: 1,
    })
    expect(reconciled.ok).toBe(true)
    if (!reconciled.ok) throw new Error('expected reconcile')
    expect(reconciled.result).toMatchObject({ outcome: 'stopped', reason: 'time-budget' })
    expect(reconciled.attempt?.sessionId).toBe(admitted.sessionId)
    expect(reconciled.pendingEvents.some((event) => event.kind === 'terminal')).toBe(true)
    expect(h.controller.createCalls).toBe(1)
    expect(h.controller.prompts).toHaveLength(1)
    expect(h.supervisor.result('task-1')).toMatchObject({
      outcome: 'stopped',
      reason: 'time-budget',
    })
    const noRetry = await h.supervisor.admit(
      taskRequest({ taskId: 'task-1', attemptId: 'attempt-2', term: 2, epoch: 1 }),
    )
    expect(noRetry).toMatchObject({ accepted: false, code: 'attempt-conflict' })
    expect(h.controller.createCalls).toBe(1)
    expect(h.controller.prompts).toHaveLength(1)

    accepted(
      await h.supervisor.admit(
        taskRequest({
          taskId: 'task-2',
          attemptId: 'attempt-2',
          leaderNodeId: 'lead-b',
          term: 2,
          epoch: 1,
          timeBudgetMs: 500,
        }),
      ),
    )
    h.now += 500
    const reconcileEnforces = await h.supervisor.reconcile({
      taskId: 'task-2',
      leaderNodeId: 'lead-b',
      term: 2,
      epoch: 1,
    })
    expect(reconcileEnforces).toMatchObject({
      ok: true,
      result: { outcome: 'stopped', reason: 'time-budget' },
    })
  })

  it('enforces cost budgets from the injected meter and stops the named run', async () => {
    const h = new Harness()
    const admitted = accepted(
      await h.supervisor.admit(taskRequest({ taskId: 'task-1', costBudget: 5 })),
    )
    expect(admitted.sessionId).toBeTruthy()
    h.cost = 4
    expect(await h.supervisor.sweep()).toEqual([])
    h.cost = 5
    const enforced = await h.supervisor.sweep()
    expect(enforced).toHaveLength(1)
    expect(enforced[0]).toMatchObject({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      reason: 'cost-budget',
      stopAcknowledged: true,
    })
    expect(enforced[0]?.result).toMatchObject({
      outcome: 'stopped',
      reason: 'cost-budget',
    })
    expect(h.meterCalls.at(-1)).toMatchObject({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      sessionId: admitted.sessionId,
    })
    expect(h.controller.cancels).toEqual([admitted.sessionId])
    expect(await h.supervisor.sweep()).toEqual([])
    expect(h.supervisor.result('task-1')).toMatchObject({
      outcome: 'stopped',
      reason: 'cost-budget',
    })
  })

  it('acknowledges cancellation only after worker confirmation and fences stale results', async () => {
    const h = new Harness()
    accepted(await h.supervisor.admit(taskRequest({ term: 2, epoch: 3 })))

    for (const bad of [
      { attemptId: 'other-attempt', term: 2, epoch: 3 },
      { attemptId: 'attempt-1', term: 1, epoch: 3 },
      { attemptId: 'attempt-1', term: 2, epoch: 2 },
    ]) {
      const stale = await h.supervisor.finishAttempt({
        taskId: 'task-1',
        attemptId: bad.attemptId,
        term: bad.term,
        epoch: bad.epoch,
        outcome: 'done',
      })
      expect(stale).toMatchObject({ ok: false, code: 'stale-result' })
    }
    expect(h.supervisor.pendingEventsForTask('task-1')).toEqual([])
    expect(h.supervisor.attempt('task-1')?.status).toBe('running')

    const unknown = await h.supervisor.finishAttempt({
      taskId: 'missing-task',
      attemptId: 'attempt-1',
      term: 2,
      epoch: 3,
      outcome: 'done',
    })
    expect(unknown).toMatchObject({ ok: false, code: 'unknown-attempt' })

    const done = await h.supervisor.finishAttempt({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      term: 2,
      epoch: 3,
      outcome: 'done',
      reference: { artifact: 'artifact://result-1' },
    })
    expect(done.ok).toBe(true)
    if (!done.ok) throw new Error('expected finish')
    expect(done.result).toMatchObject({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      term: 2,
      epoch: 3,
      outcome: 'done',
    })
    expect(
      await h.supervisor.finishAttempt({
        taskId: 'task-1',
        attemptId: 'attempt-1',
        term: 2,
        epoch: 3,
        outcome: 'done',
      }),
    ).toMatchObject({ ok: true })
    expect(h.supervisor.pendingEventsForTask('task-1')).toHaveLength(1)

    const h2 = new Harness()
    accepted(await h2.supervisor.admit(taskRequest({ term: 1, epoch: 1 })))
    const wrongAttempt = await h2.supervisor.cancel({
      taskId: 'task-1',
      attemptId: 'other-attempt',
      leaderNodeId: 'lead-a',
      term: 1,
      epoch: 1,
    })
    expect(wrongAttempt).toMatchObject({
      acknowledged: false,
      stopped: false,
      code: 'stale-attempt',
    })
    expect(h2.controller.cancelCalls).toBe(0)

    h2.controller.cancelNotAttached = true
    const unconfirmed = await h2.supervisor.cancel({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      leaderNodeId: 'lead-a',
      term: 1,
      epoch: 1,
    })
    expect(unconfirmed).toMatchObject({
      acknowledged: false,
      stopped: false,
      code: 'stop-not-confirmed',
    })
    expect(h2.supervisor.attempt('task-1')?.status).toBe('stopping')
    expect(
      h2.supervisor.pendingEventsForTask('task-1').some((event) => event.kind === 'terminal'),
    ).toBe(false)
    expect(h2.supervisor.attempt('task-1')?.result).toBeUndefined()
    const stoppedLater = await h2.supervisor.finishAttempt({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      term: 1,
      epoch: 1,
      outcome: 'stopped',
      reason: 'cancelled',
    })
    expect(stoppedLater.ok).toBe(true)
    expect(
      h2.supervisor.pendingEventsForTask('task-1').some((event) => event.kind === 'terminal'),
    ).toBe(true)
  })

  it('reconciles failover without reassigning and refuses stale leader calls', async () => {
    const h = new Harness()
    const admitted = accepted(await h.supervisor.admit(taskRequest()))
    const sessionId = admitted.sessionId
    expect(sessionId).toBeTruthy()

    const reconciled = await h.supervisor.reconcile({
      taskId: 'task-1',
      leaderNodeId: 'lead-b',
      term: 2,
      epoch: 1,
    })
    expect(reconciled.ok).toBe(true)
    if (!reconciled.ok) throw new Error('expected reconcile')
    expect(reconciled.attempt).toMatchObject({
      attemptId: 'attempt-1',
      sessionId,
      status: 'running',
      term: 1,
      epoch: 1,
    })
    expect(reconciled.observedRun).toBe('running')
    expect(h.controller.createCalls).toBe(1)
    expect(h.controller.prompts).toHaveLength(1)
    expect(h.supervisor.status().leadership).toEqual({ term: 2, epoch: 1 })

    const staleFollowUp = await h.supervisor.followUp({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      leaderNodeId: 'lead-a',
      term: 1,
      epoch: 1,
      requestId: 'stale-follow',
      prompt: 'stale leader follow-up',
    })
    expect(staleFollowUp).toMatchObject({ ok: false, code: 'stale-leadership' })
    const staleAdmit = await h.supervisor.admit(
      taskRequest({ taskId: 'task-2', leaderNodeId: 'lead-a', term: 1, epoch: 1 }),
    )
    expect(staleAdmit).toMatchObject({ accepted: false, code: 'stale-leadership' })
    const staleCancel = await h.supervisor.cancel({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      leaderNodeId: 'lead-a',
      term: 1,
      epoch: 1,
    })
    expect(staleCancel).toMatchObject({ acknowledged: false, code: 'stale-leadership' })
    const staleReconcile = await h.supervisor.reconcile({
      taskId: 'task-1',
      leaderNodeId: 'lead-a',
      term: 1,
      epoch: 1,
    })
    expect(staleReconcile).toMatchObject({ ok: false, code: 'stale-leadership' })

    const newLeaderFollowUp = await h.supervisor.followUp({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      leaderNodeId: 'lead-b',
      term: 2,
      epoch: 1,
      requestId: 'new-leader-follow',
      prompt: 'check progress',
    })
    expect(newLeaderFollowUp.ok).toBe(true)
    expect(h.controller.prompts.at(-1)).toMatchObject({
      sessionId,
      text: 'check progress',
    })
    expect(h.supervisor.attempt('task-1')).toMatchObject({ term: 1, epoch: 1 })

    const unknownTask = await h.supervisor.reconcile({
      taskId: 'never-assigned',
      leaderNodeId: 'lead-b',
      term: 2,
      epoch: 1,
    })
    expect(unknownTask).toMatchObject({ ok: true, taskId: 'never-assigned' })
    if (unknownTask.ok) {
      expect(unknownTask.attempt).toBeUndefined()
      expect(h.supervisor.attempt('never-assigned')).toBeUndefined()
    }
    expect(h.controller.createCalls).toBe(1)

    const finished = await h.supervisor.finishAttempt({
      taskId: 'task-1',
      attemptId: 'attempt-1',
      term: 1,
      epoch: 1,
      outcome: 'done',
      reference: { commit: 'abc123' },
    })
    expect(finished.ok).toBe(true)
    const afterFinish = await h.supervisor.reconcile({
      taskId: 'task-1',
      leaderNodeId: 'lead-b',
      term: 2,
      epoch: 1,
    })
    expect(afterFinish.ok).toBe(true)
    if (afterFinish.ok) {
      expect(afterFinish.result).toMatchObject({
        outcome: 'done',
        reference: { commit: 'abc123' },
      })
      expect(afterFinish.pendingEvents.some((event) => event.kind === 'terminal')).toBe(true)
    }
    expect(h.controller.createCalls).toBe(1)
    expect(h.controller.prompts).toHaveLength(2)
  })

  it('allows one unacknowledged attention per task and applies reserved-headroom backpressure', async () => {
    const h = new Harness({
      maxConcurrentRuns: 5,
      maxQueueEntries: 5,
      maxQueueBytes: 1_000_000,
    })
    accepted(await h.supervisor.admit(taskRequest({ taskId: 'task-a', attemptId: 'a1' })))
    accepted(await h.supervisor.admit(taskRequest({ taskId: 'task-b', attemptId: 'b1' })))
    const noHeadroom = await h.supervisor.admit(taskRequest({ taskId: 'task-c', attemptId: 'c1' }))
    expect(noHeadroom).toMatchObject({ accepted: false, code: 'backpressure' })
    expect(h.supervisor.attempt('task-c')).toBeUndefined()
    expect(h.controller.createCalls).toBe(2)

    const firstAttention = h.supervisor.requestAttention({
      interactionId: 'att-a1',
      taskId: 'task-a',
      attemptId: 'a1',
      kind: 'approval',
      request: { tool: 'shell' },
      expiresAt: h.now + 10_000,
    })
    expect(firstAttention.accepted).toBe(true)
    if (!firstAttention.accepted) throw new Error('expected attention')
    expect(firstAttention.event).toMatchObject({ kind: 'attention', taskId: 'task-a' })
    expect(firstAttention.event?.payload).toMatchObject({
      taskId: 'task-a',
      attemptId: 'a1',
      term: 1,
      epoch: 1,
      interactionId: 'att-a1',
    })
    const secondWhilePending = h.supervisor.requestAttention({
      interactionId: 'att-a2',
      taskId: 'task-a',
      attemptId: 'a1',
      kind: 'approval',
      request: { tool: 'shell' },
      expiresAt: h.now + 10_000,
    })
    expect(secondWhilePending).toMatchObject({ accepted: false, code: 'attention-pending' })
    expect(
      h.events.pendingForTask('task-a').filter((event) => event.kind === 'attention'),
    ).toHaveLength(1)

    const decided = h.supervisor.decideLocally({
      interactionId: 'att-a1',
      value: 'allow',
      now: h.now,
    })
    expect(decided.decision).toMatchObject({ value: 'allow', source: 'local-owner-ui' })
    expect(h.supervisor.attempt('task-a')?.status).toBe('running')
    const updated = h.supervisor
      .pendingEventsForTask('task-a')
      .find((event) => event.kind === 'attention')
    expect(updated?.id).toBe('attention:att-a1')
    expect(updated?.payload).toMatchObject({
      interaction: { id: 'att-a1', status: 'answered', decision: { value: 'allow' } },
    })
    const stillBlocked = h.supervisor.requestAttention({
      interactionId: 'att-a2',
      taskId: 'task-a',
      attemptId: 'a1',
      kind: 'approval',
      request: { tool: 'shell' },
      expiresAt: h.now + 10_000,
    })
    expect(stillBlocked).toMatchObject({ accepted: false, code: 'attention-pending' })

    expect(h.supervisor.acknowledgeEvent('attention:att-a1')).toBe(true)
    const nextAttention = h.supervisor.requestAttention({
      interactionId: 'att-a2',
      taskId: 'task-a',
      attemptId: 'a1',
      kind: 'approval',
      request: { tool: 'shell' },
      expiresAt: h.now + 10_000,
    })
    expect(nextAttention.accepted).toBe(true)
    h.supervisor.decideLocally({ interactionId: 'att-a2', value: 'allow', now: h.now })

    const taskBAttention = h.supervisor.requestAttention({
      interactionId: 'att-b1',
      taskId: 'task-b',
      attemptId: 'b1',
      kind: 'approval',
      request: { tool: 'shell' },
      expiresAt: h.now + 10_000,
    })
    expect(taskBAttention.accepted).toBe(true)
    h.supervisor.decideLocally({ interactionId: 'att-b1', value: 'allow', now: h.now })
    expect(
      h.supervisor.requestAttention({
        interactionId: 'att-b2',
        taskId: 'task-b',
        attemptId: 'b1',
        kind: 'approval',
        request: { tool: 'shell' },
        expiresAt: h.now + 10_000,
      }),
    ).toMatchObject({ accepted: false, code: 'attention-pending' })

    const doneA = await h.supervisor.finishAttempt({
      taskId: 'task-a',
      attemptId: 'a1',
      term: 1,
      epoch: 1,
      outcome: 'done',
    })
    const doneB = await h.supervisor.finishAttempt({
      taskId: 'task-b',
      attemptId: 'b1',
      term: 1,
      epoch: 1,
      outcome: 'done',
    })
    expect(doneA.ok).toBe(true)
    expect(doneB.ok).toBe(true)
    const pending = h.events.pending()
    expect(pending).toHaveLength(4)
    expect(pending.map((event) => event.id).sort()).toEqual([
      'attention:att-a2',
      'attention:att-b1',
      'terminal:task-a:a1',
      'terminal:task-b:b1',
    ])
    expect(h.events.stats()).toMatchObject({
      entries: 4,
      hardMaxEntries: 5,
      activeTasks: 0,
    })
    const stillNoRoom = await h.supervisor.admit(taskRequest({ taskId: 'task-c', attemptId: 'c1' }))
    expect(stillNoRoom).toMatchObject({ accepted: false, code: 'backpressure' })
    expect(h.supervisor.acknowledgeEvent('attention:att-a2')).toBe(true)
    expect(h.events.pending()).toHaveLength(3)
    const resumed = accepted(
      await h.supervisor.admit(taskRequest({ taskId: 'task-c', attemptId: 'c1' })),
    )
    expect(resumed.status).toBe('running')
    expect(h.events.stats()).toMatchObject({ entries: 3, activeTasks: 1 })
  })

  it('rejects attention records larger than the queue record limit without opening interactions', async () => {
    const h = new Harness({ reserveBytesPerEvent: 512 })
    accepted(await h.supervisor.admit(taskRequest()))
    const tooLarge = h.supervisor.requestAttention({
      interactionId: 'too-large',
      taskId: 'task-1',
      attemptId: 'attempt-1',
      kind: 'approval',
      request: { blob: 'x'.repeat(2000) },
      expiresAt: h.now + 10_000,
    })
    expect(tooLarge).toMatchObject({ accepted: false, code: 'event-too-large' })
    expect(h.supervisor.pendingInteractions()).toEqual([])
    expect(h.supervisor.attempt('task-1')?.status).toBe('running')
    const small = h.supervisor.requestAttention({
      interactionId: 'small',
      taskId: 'task-1',
      attemptId: 'attempt-1',
      kind: 'approval',
      request: { tool: 'shell' },
      expiresAt: h.now + 10_000,
    })
    expect(small.accepted).toBe(true)
  })

  it('accepts local worker owner UI decisions without proof and refuses unproven relayed decisions', async () => {
    const h = new Harness()
    accepted(await h.supervisor.admit(taskRequest()))
    const local = openApproval(h, 'local-first')
    const decided = h.supervisor.decideLocally({
      interactionId: local.id,
      value: 'allow',
      now: h.now,
    })
    expect(decided.decision).toMatchObject({ value: 'allow', source: 'local-owner-ui' })
    expect(h.supervisor.attempt('task-1')?.status).toBe('running')

    const owner = makeOwner()
    const trust = trustFor(owner)
    const lateProof = approvalProof(owner, local, 'allow', 'late-proof', h.now)
    await expect(
      h.supervisor.decideRemote({
        interactionId: local.id,
        value: 'allow',
        proof: lateProof,
        trustState: trust,
        trustConfirmation: freshConfirmation(trust, h.now),
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'already-answered' })
    h.supervisor.acknowledgeEvent('attention:local-first')

    const probe = openApproval(h, 'probe')
    const confirmation = freshConfirmation(trust, h.now)
    await expect(
      h.supervisor.decideRemote({
        interactionId: probe.id,
        value: 'allow',
        trustState: trust,
        trustConfirmation: confirmation,
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'owner-proof-required' })

    const allowProof = approvalProof(owner, probe, 'allow', 'probe-allow', h.now)
    await expect(
      h.supervisor.decideRemote({
        interactionId: probe.id,
        value: 'deny',
        proof: allowProof,
        trustState: trust,
        trustConfirmation: confirmation,
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'binding-mismatch' })

    const tamperedProof: OwnerProof = { ...allowProof, signature: `${allowProof.signature}x` }
    await expect(
      h.supervisor.decideRemote({
        interactionId: probe.id,
        value: 'allow',
        proof: tamperedProof,
        trustState: trust,
        trustConfirmation: confirmation,
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'invalid-proof' })

    const wrongTarget = approvalProof(
      owner,
      probe,
      'allow',
      'probe-wrong-target',
      h.now,
      'other-worker',
    )
    await expect(
      h.supervisor.decideRemote({
        interactionId: probe.id,
        value: 'allow',
        proof: wrongTarget,
        trustState: trust,
        trustConfirmation: confirmation,
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'binding-mismatch' })

    const expiredProof = makeProof(
      owner,
      'cred-1',
      interactionDecisionBinding(probe, 'allow', 'worker-a'),
      'probe-expired',
      { issuedAt: h.now - 2000, expiresAt: h.now - 1000 },
    )
    await expect(
      h.supervisor.decideRemote({
        interactionId: probe.id,
        value: 'allow',
        proof: expiredProof,
        trustState: trust,
        trustConfirmation: confirmation,
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'proof-expired' })
    expect(h.supervisor.interactions.get(probe.id)?.status).toBe('pending')

    h.supervisor.setOnline(false)
    await expect(
      h.supervisor.decideRemote({
        interactionId: probe.id,
        value: 'allow',
        proof: allowProof,
        trustState: trust,
        trustConfirmation: confirmation,
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'worker-offline' })
    const localOffline = h.supervisor.decideLocally({
      interactionId: probe.id,
      value: 'deny',
      now: h.now,
    })
    expect(localOffline.decision).toMatchObject({ value: 'deny', source: 'local-owner-ui' })
    h.supervisor.setOnline(true)
    expect(h.supervisor.attempt('task-1')?.status).toBe('running')
  })

  it('fails closed on stale or revoked owner trust while local worker UI keeps working', async () => {
    const h = new Harness()
    accepted(await h.supervisor.admit(taskRequest()))
    const record = openApproval(h, 'trust-case')
    const owner = makeOwner()
    const trust = trustFor(owner)
    const proof = approvalProof(owner, record, 'allow', 'trust-proof', h.now)

    await expect(
      h.supervisor.decideRemote({
        interactionId: record.id,
        value: 'allow',
        proof,
        trustState: trust,
        trustConfirmation: { revision: trust.revision + 1, confirmedAt: h.now - 100 },
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'trust-stale' })
    await expect(
      h.supervisor.decideRemote({
        interactionId: record.id,
        value: 'allow',
        proof,
        trustState: trust,
        trustConfirmation: { revision: trust.revision, confirmedAt: h.now - 5000 },
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'trust-stale' })
    await expect(
      h.supervisor.decideRemote({
        interactionId: record.id,
        value: 'allow',
        proof,
        trustState: trust,
        trustConfirmation: null,
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'trust-unconfirmed' })

    const removeProof = makeProof(
      owner,
      'cred-1',
      ownerTrustCommandBinding({
        clusterId: ownerConfig.clusterId,
        kind: 'owner.remove',
        targetNode: 'worker-a',
        credentialId: 'cred-1',
      }),
      'remove-cred-1',
      { issuedAt: h.now - 100, expiresAt: h.now + 1000 },
    )
    const revokedTrust = await applyOwnerTrustCommand(
      trust,
      {
        clusterId: ownerConfig.clusterId,
        kind: 'owner.remove',
        targetNode: 'worker-a',
        credentialId: 'cred-1',
        proof: removeProof,
      },
      ownerConfig,
      ownerVerifier,
    )
    expect(revokedTrust.revision).toBe(trust.revision + 1)
    expect(revokedTrust.ownerDevices).toHaveLength(0)

    await expect(
      h.supervisor.decideRemote({
        interactionId: record.id,
        value: 'allow',
        proof,
        trustState: trust,
        trustConfirmation: { revision: revokedTrust.revision, confirmedAt: h.now - 100 },
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'trust-stale' })
    await expect(
      h.supervisor.decideRemote({
        interactionId: record.id,
        value: 'allow',
        proof,
        trustState: revokedTrust,
        trustConfirmation: { revision: revokedTrust.revision, confirmedAt: h.now - 100 },
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'unknown-owner-device' })
    expect(h.supervisor.interactions.get(record.id)?.status).toBe('pending')

    const local = h.supervisor.decideLocally({
      interactionId: record.id,
      value: 'deny',
      now: h.now,
    })
    expect(local.decision).toMatchObject({ value: 'deny', source: 'local-owner-ui' })
    expect(h.supervisor.attempt('task-1')?.status).toBe('running')
  })

  it('accepts a fresh proven owner decision once and rejects durable proof replay after restart', async () => {
    const h = new Harness()
    accepted(await h.supervisor.admit(taskRequest()))
    const owner = makeOwner()
    const trust = trustFor(owner)
    const confirmation = freshConfirmation(trust, h.now)

    const first = openApproval(h, 'valid-1')
    const firstProof = approvalProof(owner, first, 'allow', 'one-shot-proof', h.now)
    const decided = await h.supervisor.decideRemote({
      interactionId: first.id,
      value: 'allow',
      proof: firstProof,
      trustState: trust,
      trustConfirmation: confirmation,
      now: h.now,
    })
    expect(decided.decision).toMatchObject({ value: 'allow', source: 'remote-owner' })
    expect(h.supervisor.attempt('task-1')?.status).toBe('running')
    const overlay = h.supervisor
      .pendingEventsForTask('task-1')
      .find((event) => event.kind === 'attention')
    expect(overlay?.id).toBe('attention:valid-1')
    expect(overlay?.payload).toMatchObject({
      interaction: { id: 'valid-1', status: 'answered', decision: { value: 'allow' } },
    })
    expect(() =>
      h.supervisor.decideLocally({ interactionId: first.id, value: 'deny', now: h.now }),
    ).toThrowError(expect.objectContaining({ code: 'already-answered' }))
    h.supervisor.acknowledgeEvent('attention:valid-1')

    const second = openApproval(h, 'valid-2')
    await expect(
      h.supervisor.decideRemote({
        interactionId: second.id,
        value: 'allow',
        proof: firstProof,
        trustState: trust,
        trustConfirmation: confirmation,
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'proof-replayed' })
    h.supervisor.decideLocally({ interactionId: second.id, value: 'deny', now: h.now })
    h.supervisor.acknowledgeEvent('attention:valid-2')
    expect(h.supervisor.interactions.get(second.id)?.decision).toMatchObject({
      value: 'deny',
      source: 'local-owner-ui',
    })

    h.restart()
    expect(h.supervisor.attempt('task-1')?.status).toBe('running')
    expect(h.supervisor.interactions.get(second.id)?.decision).toMatchObject({
      value: 'deny',
      source: 'local-owner-ui',
    })
    const third = openApproval(h, 'valid-3')
    await expect(
      h.supervisor.decideRemote({
        interactionId: third.id,
        value: 'allow',
        proof: firstProof,
        trustState: trust,
        trustConfirmation: freshConfirmation(trust, h.now),
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'proof-replayed' })

    const freshProof = approvalProof(owner, third, 'allow', 'fresh-proof', h.now)
    const freshDecision = await h.supervisor.decideRemote({
      interactionId: third.id,
      value: 'allow',
      proof: freshProof,
      trustState: trust,
      trustConfirmation: freshConfirmation(trust, h.now),
      now: h.now,
    })
    expect(freshDecision.decision).toMatchObject({ value: 'allow', source: 'remote-owner' })
  })

  it('resolves owner trust only from the provider and ignores caller-supplied trust', async () => {
    const owner = makeOwner()
    const trust = trustFor(owner)
    let snapshot: WorkerOwnerTrustSnapshot | null = null
    const h = new Harness({ ownerTrustProvider: () => snapshot })
    accepted(await h.supervisor.admit(taskRequest()))
    snapshot = { trustState: trust, trustConfirmation: freshConfirmation(trust, h.now) }

    const omittedRecord = openApproval(h, 'provider-omitted-trust')
    const omittedProof = approvalProof(
      owner,
      omittedRecord,
      'allow',
      'provider-omitted-trust-proof',
      h.now,
    )
    const decidedWithoutTrust = await h.supervisor.decideRemote({
      interactionId: omittedRecord.id,
      value: 'allow',
      proof: omittedProof,
      now: h.now,
    })
    expect(decidedWithoutTrust.decision).toMatchObject({ value: 'allow', source: 'remote-owner' })
    expect(h.supervisor.attempt('task-1')?.status).toBe('running')
    h.supervisor.acknowledgeEvent('attention:provider-omitted-trust')

    const tamperedRecord = openApproval(h, 'provider-ignores-caller')
    const tamperedProof = approvalProof(
      owner,
      tamperedRecord,
      'allow',
      'provider-ignores-caller-proof',
      h.now,
    )
    const decidedDespiteCaller = await h.supervisor.decideRemote({
      interactionId: tamperedRecord.id,
      value: 'allow',
      proof: tamperedProof,
      trustState: { ...trust, revision: trust.revision + 9 },
      trustConfirmation: { revision: trust.revision + 9, confirmedAt: h.now - 5000 },
      now: h.now,
    })
    expect(decidedDespiteCaller.decision).toMatchObject({
      value: 'allow',
      source: 'remote-owner',
    })
    h.supervisor.acknowledgeEvent('attention:provider-ignores-caller')
  })

  it('fails closed when the owner trust provider is missing, unconfirmed or throws while local decisions work', async () => {
    const owner = makeOwner()
    const trust = trustFor(owner)
    const bare = new Harness()
    accepted(await bare.supervisor.admit(taskRequest()))
    const bareRecord = openApproval(bare, 'no-provider')
    const bareProof = approvalProof(owner, bareRecord, 'allow', 'no-provider-proof', bare.now)
    await expect(
      bare.supervisor.decideRemote({
        interactionId: bareRecord.id,
        value: 'allow',
        proof: bareProof,
        now: bare.now,
      }),
    ).rejects.toMatchObject({ code: 'trust-unconfigured' })
    expect(bare.supervisor.interactions.get(bareRecord.id)?.status).toBe('pending')

    let snapshot: WorkerOwnerTrustSnapshot | null = null
    let providerError: Error | null = null
    const h = new Harness({
      ownerTrustProvider: () => {
        if (providerError !== null) throw providerError
        return snapshot
      },
    })
    accepted(await h.supervisor.admit(taskRequest()))
    const record = openApproval(h, 'provider-fail')
    const proof = approvalProof(owner, record, 'allow', 'provider-fail-proof', h.now)

    await expect(
      h.supervisor.decideRemote({
        interactionId: record.id,
        value: 'allow',
        proof,
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'trust-unconfirmed' })

    providerError = new Error('replica unavailable: secret-token')
    let caught: unknown
    try {
      await h.supervisor.decideRemote({
        interactionId: record.id,
        value: 'allow',
        proof,
        now: h.now,
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({ code: 'trust-unconfirmed' })
    expect((caught as Error).message).not.toContain('secret-token')
    expect(h.supervisor.interactions.get(record.id)?.status).toBe('pending')

    providerError = null
    snapshot = { trustState: trust, trustConfirmation: freshConfirmation(trust, h.now) }
    expect(h.supervisor.attempt('task-1')?.status).toBe('waiting-human')
    const local = h.supervisor.decideLocally({
      interactionId: record.id,
      value: 'deny',
      now: h.now,
    })
    expect(local.decision).toMatchObject({ value: 'deny', source: 'local-owner-ui' })
    expect(h.supervisor.attempt('task-1')?.status).toBe('running')
  })

  it('uses provider trust over caller trust and rejects stale, revoked or mismatched confirmations', async () => {
    const owner = makeOwner()
    const trust = trustFor(owner)
    const revokedTrust = await revokeOwnerCredential(owner, trust, 10_000, 'remove-provider')
    let snapshot: WorkerOwnerTrustSnapshot | null = null
    const h = new Harness({ ownerTrustProvider: () => snapshot })
    accepted(await h.supervisor.admit(taskRequest()))

    snapshot = {
      trustState: revokedTrust,
      trustConfirmation: { revision: revokedTrust.revision, confirmedAt: h.now - 100 },
    }
    const revokedRecord = openApproval(h, 'provider-revoked')
    const revokedProof = approvalProof(
      owner,
      revokedRecord,
      'allow',
      'provider-revoked-proof',
      h.now,
    )
    await expect(
      h.supervisor.decideRemote({
        interactionId: revokedRecord.id,
        value: 'allow',
        proof: revokedProof,
        trustState: trust,
        trustConfirmation: freshConfirmation(trust, h.now),
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'unknown-owner-device' })
    h.supervisor.decideLocally({ interactionId: revokedRecord.id, value: 'deny', now: h.now })
    h.supervisor.acknowledgeEvent('attention:provider-revoked')

    snapshot = {
      trustState: trust,
      trustConfirmation: { revision: trust.revision, confirmedAt: h.now - 5000 },
    }
    const staleRecord = openApproval(h, 'provider-stale')
    const staleProof = approvalProof(owner, staleRecord, 'allow', 'provider-stale-proof', h.now)
    await expect(
      h.supervisor.decideRemote({
        interactionId: staleRecord.id,
        value: 'allow',
        proof: staleProof,
        trustState: trust,
        trustConfirmation: freshConfirmation(trust, h.now),
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'trust-stale' })
    h.supervisor.decideLocally({ interactionId: staleRecord.id, value: 'deny', now: h.now })
    h.supervisor.acknowledgeEvent('attention:provider-stale')

    snapshot = {
      trustState: trust,
      trustConfirmation: { revision: trust.revision + 1, confirmedAt: h.now - 100 },
    }
    const mismatchRecord = openApproval(h, 'provider-mismatch')
    const mismatchProof = approvalProof(
      owner,
      mismatchRecord,
      'allow',
      'provider-mismatch-proof',
      h.now,
    )
    await expect(
      h.supervisor.decideRemote({
        interactionId: mismatchRecord.id,
        value: 'allow',
        proof: mismatchProof,
        trustState: trust,
        trustConfirmation: freshConfirmation(trust, h.now),
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'trust-stale' })
    h.supervisor.decideLocally({ interactionId: mismatchRecord.id, value: 'deny', now: h.now })
    h.supervisor.acknowledgeEvent('attention:provider-mismatch')

    snapshot = { trustState: trust, trustConfirmation: null }
    const unconfirmedRecord = openApproval(h, 'provider-unconfirmed')
    const unconfirmedProof = approvalProof(
      owner,
      unconfirmedRecord,
      'allow',
      'provider-unconfirmed-proof',
      h.now,
    )
    await expect(
      h.supervisor.decideRemote({
        interactionId: unconfirmedRecord.id,
        value: 'allow',
        proof: unconfirmedProof,
        trustState: trust,
        trustConfirmation: freshConfirmation(trust, h.now),
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'trust-unconfirmed' })
    h.supervisor.decideLocally({ interactionId: unconfirmedRecord.id, value: 'deny', now: h.now })
    h.supervisor.acknowledgeEvent('attention:provider-unconfirmed')

    snapshot = { trustState: trust, trustConfirmation: freshConfirmation(trust, h.now) }
    const validRecord = openApproval(h, 'provider-valid')
    const validProof = approvalProof(owner, validRecord, 'allow', 'provider-valid-proof', h.now)
    const decided = await h.supervisor.decideRemote({
      interactionId: validRecord.id,
      value: 'allow',
      proof: validProof,
      trustState: revokedTrust,
      trustConfirmation: { revision: revokedTrust.revision + 7, confirmedAt: h.now - 5000 },
      now: h.now,
    })
    expect(decided.decision).toMatchObject({ value: 'allow', source: 'remote-owner' })
    expect(h.supervisor.attempt('task-1')?.status).toBe('running')
    h.supervisor.acknowledgeEvent('attention:provider-valid')

    const replayRecord = openApproval(h, 'provider-replay')
    await expect(
      h.supervisor.decideRemote({
        interactionId: replayRecord.id,
        value: 'allow',
        proof: validProof,
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'proof-replayed' })
    h.supervisor.decideLocally({ interactionId: replayRecord.id, value: 'deny', now: h.now })
    h.supervisor.acknowledgeEvent('attention:provider-replay')

    h.restart()
    expect(h.supervisor.attempt('task-1')?.status).toBe('running')
    const durableReplay = openApproval(h, 'provider-replay-restart')
    await expect(
      h.supervisor.decideRemote({
        interactionId: durableReplay.id,
        value: 'allow',
        proof: validProof,
        now: h.now,
      }),
    ).rejects.toMatchObject({ code: 'proof-replayed' })
    h.supervisor.decideLocally({ interactionId: durableReplay.id, value: 'deny', now: h.now })
  })

  it('enforces time budgets autonomously on the background sweep timer', async () => {
    const h = new Harness({ budgetSweepIntervalMs: 100 })
    const admitted = accepted(
      await h.supervisor.admit(
        taskRequest({ taskId: 'task-time', timeBudgetMs: 1000, costBudget: 10_000 }),
      ),
    )
    try {
      vi.useFakeTimers()
      h.supervisor.start()
      h.supervisor.start()
      h.now = admitted.deadlineAt
      await vi.advanceTimersByTimeAsync(100)
      expect(h.supervisor.attempt('task-time')).toMatchObject({
        status: 'stopped',
        result: { outcome: 'stopped', reason: 'time-budget' },
      })
      expect(h.controller.cancels).toEqual([admitted.sessionId])
      const terminal = h.supervisor
        .pendingEventsForTask('task-time')
        .find((event) => event.kind === 'terminal')
      expect(terminal?.payload).toMatchObject({
        taskId: 'task-time',
        attemptId: 'attempt-1',
        outcome: 'stopped',
        reason: 'time-budget',
      })
    } finally {
      h.supervisor.stop()
      vi.useRealTimers()
    }
  })

  it('enforces cost budgets autonomously from the injected meter', async () => {
    const h = new Harness({ budgetSweepIntervalMs: 50 })
    const admitted = accepted(
      await h.supervisor.admit(taskRequest({ taskId: 'task-cost', costBudget: 5 })),
    )
    try {
      vi.useFakeTimers()
      h.supervisor.start()
      h.cost = 5
      await vi.advanceTimersByTimeAsync(50)
      expect(h.supervisor.attempt('task-cost')).toMatchObject({
        status: 'stopped',
        result: { outcome: 'stopped', reason: 'cost-budget' },
      })
      expect(h.meterCalls.at(-1)).toMatchObject({
        taskId: 'task-cost',
        attemptId: 'attempt-1',
        sessionId: admitted.sessionId,
      })
      expect(h.controller.cancels).toEqual([admitted.sessionId])
      const terminal = h.supervisor
        .pendingEventsForTask('task-cost')
        .find((event) => event.kind === 'terminal')
      expect(terminal?.payload).toMatchObject({
        taskId: 'task-cost',
        attemptId: 'attempt-1',
        outcome: 'stopped',
        reason: 'cost-budget',
      })
    } finally {
      h.supervisor.stop()
      vi.useRealTimers()
    }
  })

  it('stops the background budget timer idempotently and prevents further sweeps', async () => {
    const h = new Harness({ budgetSweepIntervalMs: 100 })
    accepted(await h.supervisor.admit(taskRequest({ taskId: 'task-stop', costBudget: 5 })))
    try {
      vi.useFakeTimers()
      h.supervisor.start()
      h.supervisor.start()
      await vi.advanceTimersByTimeAsync(100)
      expect(h.meterCalls).toHaveLength(1)
      h.supervisor.stop()
      h.supervisor.stop()
      h.cost = 5
      h.now += 120_000
      await vi.advanceTimersByTimeAsync(1000)
      expect(h.meterCalls).toHaveLength(1)
      expect(h.supervisor.attempt('task-stop')?.status).toBe('running')
      expect(h.supervisor.pendingEventsForTask('task-stop')).toEqual([])
    } finally {
      h.supervisor.stop()
      vi.useRealTimers()
    }
  })

  it('never reports a helper result as done without a worker-observed terminal outcome', async () => {
    const h = new Harness()
    const admitted = accepted(await h.supervisor.admit(taskRequest()))
    expect(admitted.status).toBe('running')
    const reconciled = await h.supervisor.reconcile({
      taskId: 'task-1',
      leaderNodeId: 'lead-a',
      term: 1,
      epoch: 1,
    })
    expect(reconciled.ok).toBe(true)
    if (!reconciled.ok) throw new Error('expected reconcile')
    expect(reconciled.result).toBeUndefined()
    expect(reconciled.attempt?.status).toBe('running')
    expect(reconciled.observedRun).toBe('running')
    h.sessions.map.delete(admitted.sessionId ?? '')
    const missing = await h.supervisor.reconcile({
      taskId: 'task-1',
      leaderNodeId: 'lead-a',
      term: 2,
      epoch: 1,
    })
    expect(missing.ok).toBe(true)
    if (missing.ok) {
      expect(missing.observedRun).toBe('missing')
      expect(missing.result).toBeUndefined()
      expect(missing.attempt?.status).toBe('running')
    }
    expect(h.supervisor.result('task-1')).toBeUndefined()
    expect(h.controller.createCalls).toBe(1)
  })
})
