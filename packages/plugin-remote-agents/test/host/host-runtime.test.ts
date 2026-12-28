import { generateKeyPairSync, type KeyObject, sign, verify } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  canonicalOwnerProofMessage,
  InteractionAuthority,
  NodeEventQueue,
  type OwnerAuthorityConfig,
  type OwnerDeviceRegistration,
  type OwnerProof,
  type OwnerProofBinding,
  type OwnerProofVerifier,
  type RaftClock,
} from '@dsh-studio/mesh-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_OWNER_UI } from '../../src/host/cluster.js'
import { apply } from '../../src/host/index.js'
import {
  type LeadBindingIntent,
  type LeadReplicatedState,
  leadBindProofBinding,
} from '../../src/host/lead.js'
import {
  createRemoteAgentsHost,
  type RemoteAgentsHostOptions,
  resolveRemoteAgentsConfig,
} from '../../src/host/runtime.js'
import { createLeadSessionHost } from '../../src/host/session-host.js'
import { REMOTE_AGENT_TOOL_NAMES, type RemoteAgentToolDefinition } from '../../src/host/tools.js'
import { type WorkerNodeAdapter, WorkerSupervisor } from '../../src/host/worker.js'

const RP_ID = 'dsh.local'
const ORIGIN = 'https://dsh.local'
const CLUSTER_ID = 'runtime-cluster'
const NODE_ID = 'n1'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-remote-runtime-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

interface TestOwner {
  readonly publicKey: string
  readonly privateKey: KeyObject
  readonly sign: (message: string) => string
}

function makeOwner(): TestOwner {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKey,
    sign: (message) => sign(null, Buffer.from(message, 'utf8'), privateKey).toString('base64url'),
  }
}

const verifier: OwnerProofVerifier = {
  verify: (proof, message, device) => {
    try {
      return verify(
        null,
        Buffer.from(message, 'utf8'),
        device.publicKey,
        Buffer.from(proof.signature, 'base64url'),
      )
    } catch {
      return false
    }
  },
}

function registration(owner: TestOwner, credentialId: string): OwnerDeviceRegistration {
  return {
    credentialId,
    publicKey: owner.publicKey,
    rpId: RP_ID,
    origin: ORIGIN,
    userVerified: true,
    label: credentialId,
  }
}

function makeProof(
  owner: TestOwner,
  credentialId: string,
  binding: OwnerProofBinding,
  proofId: string,
  now: number,
): OwnerProof {
  const unsigned: OwnerProof = {
    version: 1,
    proofId,
    nonce: `nonce-${proofId}`,
    credentialId,
    ...binding,
    issuedAt: now - 1000,
    expiresAt: now + 60_000,
    userVerified: true,
    signature: '',
  }
  return { ...unsigned, signature: owner.sign(canonicalOwnerProofMessage(unsigned)) }
}

interface ManualTimer {
  readonly id: number
  readonly at: number
  readonly run: () => void
}

class ManualClock implements RaftClock {
  private time = 0
  private nextId = 1
  private readonly timers = new Map<number, ManualTimer>()

  now(): number {
    return this.time
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    const id = this.nextId
    this.nextId += 1
    this.timers.set(id, { id, at: this.time + Math.max(0, delayMs), run: callback })
    return id
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === 'number') this.timers.delete(handle)
  }

  async advance(ms: number): Promise<void> {
    const target = this.time + ms
    for (;;) {
      let next: ManualTimer | undefined
      for (const timer of this.timers.values()) {
        if (timer.at > target) continue
        if (
          next === undefined ||
          timer.at < next.at ||
          (timer.at === next.at && timer.id < next.id)
        ) {
          next = timer
        }
      }
      if (next === undefined) break
      this.timers.delete(next.id)
      this.time = Math.max(this.time, next.at)
      next.run()
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    this.time = target
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

async function waitFor(predicate: () => boolean, attempts = 300): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (predicate()) return
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  throw new Error('condition was not reached')
}

function fakeWorkerAdapter(): WorkerNodeAdapter {
  return {
    create: async () => ({ sessionId: 'helper-1' }),
    prompt: async () => ({ accepted: true, outcome: 'delivered' }),
    stopRun: async () => ({ stopped: true }),
  }
}

interface ToolRegistryFake {
  readonly registered: RemoteAgentToolDefinition[]
  readonly disposed: string[]
  register(definition: RemoteAgentToolDefinition): () => void
}

function toolRegistry(): ToolRegistryFake {
  const registered: RemoteAgentToolDefinition[] = []
  const disposed: string[] = []
  return {
    registered,
    disposed,
    register(definition) {
      registered.push(definition)
      return () => {
        disposed.push(definition.name)
      }
    },
  }
}

function runtimeOptions(
  stateDir: string,
  options: {
    readonly clock?: ManualClock
    readonly wallClock?: { value: number }
    readonly role?: 'voter' | 'worker' | 'both'
    readonly workerFactory?: RemoteAgentsHostOptions['workerFactory']
    readonly leadSessionHost?: RemoteAgentsHostOptions['leadSessionHost']
  } = {},
): RemoteAgentsHostOptions {
  const clock = options.clock ?? new ManualClock()
  const wallClock = options.wallClock ?? { value: 1000 }
  return {
    stateDir,
    rpId: RP_ID,
    origin: ORIGIN,
    verifier,
    hasOwnerUi: true,
    role: options.role ?? 'voter',
    nodeId: NODE_ID,
    clusterId: CLUSTER_ID,
    now: () => wallClock.value,
    wallClock: () => wallClock.value,
    raft: {
      clock,
      random: () => 0,
      heartbeatIntervalMs: 10,
      electionTimeoutMs: 20,
      leaseDurationMs: 15,
      handoffDelayMs: 0,
      rpcTimeoutMs: 10,
    },
    ...(options.workerFactory === undefined ? {} : { workerFactory: options.workerFactory }),
    ...(options.leadSessionHost === undefined ? {} : { leadSessionHost: options.leadSessionHost }),
  }
}

describe('remote-agents Host runtime', () => {
  it('shares one Raft log for owner trust, lead binding and board, wires workers/tools and stops cleanly', async () => {
    const stateDir = tempDir()
    const workspaceDir = join(stateDir, 'workspace')
    mkdirSync(workspaceDir, { recursive: true })
    const clock = new ManualClock()
    const wallClock = { value: 1000 }
    const owner = makeOwner()
    const tools = toolRegistry()
    let workerCreated = 0
    let worker: WorkerSupervisor | undefined
    const options = runtimeOptions(stateDir, {
      clock,
      wallClock,
      role: 'both',
      workerFactory: (context) => {
        workerCreated += 1
        const workerDir = join(stateDir, 'worker', context.nodeId)
        worker = new WorkerSupervisor({
          nodeId: context.nodeId,
          statePath: join(workerDir, 'supervisor.json'),
          adapter: fakeWorkerAdapter(),
          events: new NodeEventQueue({
            statePath: join(workerDir, 'events.json'),
            maxEntries: 64,
            maxBytes: 1_000_000,
            reserveBytesPerEvent: 4096,
          }),
          interactions: new InteractionAuthority({
            nodeId: context.nodeId,
            statePath: join(workerDir, 'interactions.json'),
            ownerConfig: { clusterId: CLUSTER_ID, rpId: RP_ID, origin: ORIGIN },
            ownerVerifier: verifier,
          }),
          workspaces: [{ id: 'project', title: 'Project', path: workspaceDir }],
          allowedWorkspaceRoots: [workspaceDir],
          maxConcurrentRuns: 2,
          defaultTimeBudgetMs: 60_000,
          defaultCostBudget: 100_000,
        })
        return worker
      },
    })
    const runtime = createRemoteAgentsHost({
      ...options,
      localWorkerInfo: {
        os: 'test-os',
        labels: ['gpu'],
        workspaces: ['project'],
        resources: [{ id: 'gpu', capacity: 1, available: 1, labels: ['cuda'] }],
      },
    })
    expect(runtime.cluster.replicationHost).toBeUndefined()
    expect((await runtime.start()).state).toBe('enabled-unconfigured')
    expect(runtime.cluster.replicationHost).toBeUndefined()
    await runtime.cluster.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: {
        registration: registration(owner, 'owner-1'),
        localConfirmation: true,
      },
    })
    await clock.advance(60)
    await waitFor(() => runtime.cluster.status().activeLeader)
    const lease = runtime.lead.leaseStatus()
    expect(lease.active).toBe(true)
    expect(lease.term).toBeGreaterThanOrEqual(1)
    expect(lease.epoch).not.toBeNull()
    const intent: LeadBindingIntent = {
      nodeId: NODE_ID,
      sessionId: 'lead-session-1',
      term: lease.term,
      epoch: lease.epoch ?? 1,
    }
    const config: OwnerAuthorityConfig = {
      clusterId: CLUSTER_ID,
      rpId: RP_ID,
      origin: ORIGIN,
    }
    expect(config.clusterId).toBe(CLUSTER_ID)
    const proof = makeProof(
      owner,
      'owner-1',
      leadBindProofBinding(CLUSTER_ID, intent),
      'bind-1',
      wallClock.value,
    )
    const bound = await runtime.lead.bindLead(LOCAL_OWNER_UI, {
      sessionId: 'lead-session-1',
      proof,
    })
    expect(bound.binding).toMatchObject({
      nodeId: NODE_ID,
      sessionId: 'lead-session-1',
      active: true,
    })
    const shared = runtime.cluster.replicationHost?.state as LeadReplicatedState | undefined
    expect(shared?.ownerTrust.configured).toBe(true)
    expect(shared?.board.leadBinding?.sessionId).toBe('lead-session-1')

    const caller = runtime.resolveLeadCaller({ sessionId: 'lead-session-1' })
    const created = await runtime.applyBoardCommand(caller, {
      id: 'task-command-1',
      kind: 'task.create',
      taskId: 'task-1',
      title: 'Build the thing',
    })
    expect(created.ok).toBe(true)
    expect(
      (runtime.cluster.replicationHost?.state as LeadReplicatedState | undefined)?.board.tasks[
        'task-1'
      ],
    ).toMatchObject({ id: 'task-1', title: 'Build the thing' })

    const placement = await runtime.workers.list()
    expect(placement).toHaveLength(1)
    expect(placement[0]).toMatchObject({
      nodeId: NODE_ID,
      os: 'test-os',
      labels: ['gpu'],
      maxConcurrentRuns: 2,
      availableRuns: 2,
      resources: [{ id: 'gpu', capacity: 1, labels: ['cuda'] }],
    })
    expect(workerCreated).toBe(1)
    expect(runtime.workers.get(NODE_ID)).toBeDefined()
    expect(runtime.workers.get('other')).toBeUndefined()
    expect(worker).toBeDefined()

    const disposeTools = runtime.registerTools(tools)
    expect(tools.registered.map((definition) => definition.name)).toEqual([
      ...REMOTE_AGENT_TOOL_NAMES,
    ])
    expect(runtime.registerTools(tools)).toBe(disposeTools)
    disposeTools()
    expect(tools.disposed).toEqual([...REMOTE_AGENT_TOOL_NAMES])

    runtime.registerTools(tools)
    await runtime.stop()
    expect(tools.disposed).toHaveLength(REMOTE_AGENT_TOOL_NAMES.length * 2)
    expect(runtime.cluster.status().state).toBe('disabled')
    expect(runtime.cluster.replicationHost).toBeUndefined()
    const persisted = JSON.parse(readFileSync(join(stateDir, 'raft-state.json'), 'utf8')) as {
      entries?: { command?: { type?: string } }[]
    }
    expect(persisted.entries?.map((entry) => entry.command?.type)).toEqual(
      expect.arrayContaining(['cluster.genesis', 'lead.bind', 'board']),
    )
  })

  it('uses the injected worker dispatch directory when supplied, matching the tools tests contract', async () => {
    const stateDir = tempDir()
    const clock = new ManualClock()
    const wallClock = { value: 1000 }
    const owner = makeOwner()
    const listed: never[] = []
    const runtime = createRemoteAgentsHost({
      ...runtimeOptions(stateDir, { clock, wallClock, role: 'both' }),
      workerFactory: () => {
        throw new Error('worker factory should not run when an explicit directory is supplied')
      },
      workers: {
        list: () => listed,
        get: () => undefined,
      },
    })
    await runtime.start()
    await runtime.cluster.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: {
        registration: registration(owner, 'owner-1'),
        localConfirmation: true,
      },
    })
    await runtime.stop()
    expect(runtime.workers.list()).toEqual([])
  })

  it('restores the board and owner trust through the same composed Raft state on restart', async () => {
    const stateDir = tempDir()
    const wallClock = { value: 1000 }
    const owner = makeOwner()
    const clock = new ManualClock()
    const first = createRemoteAgentsHost(runtimeOptions(stateDir, { clock, wallClock }))
    await first.start()
    await first.cluster.configureCluster(LOCAL_OWNER_UI, {
      bootstrapOwner: {
        registration: registration(owner, 'owner-1'),
        localConfirmation: true,
      },
    })
    await clock.advance(60)
    await waitFor(() => first.cluster.status().activeLeader)
    const lease = first.lead.leaseStatus()
    const intent: LeadBindingIntent = {
      nodeId: NODE_ID,
      sessionId: 'lead-session-1',
      term: lease.term,
      epoch: lease.epoch ?? 1,
    }
    const proof = makeProof(
      owner,
      'owner-1',
      leadBindProofBinding(CLUSTER_ID, intent),
      'bind-restart',
      wallClock.value,
    )
    await first.lead.bindLead(LOCAL_OWNER_UI, { sessionId: 'lead-session-1', proof })
    const caller = first.resolveLeadCaller({ sessionId: 'lead-session-1' })
    await first.applyBoardCommand(caller, {
      id: 'task-command-restart',
      kind: 'task.create',
      taskId: 'task-restart',
      title: 'Survive restart',
    })
    await first.stop()

    const restartedClock = new ManualClock()
    const second = createRemoteAgentsHost({
      ...runtimeOptions(stateDir, { clock: restartedClock, wallClock }),
    })
    const started = await second.start()
    expect(started).toMatchObject({ state: 'configured', nodeId: NODE_ID, configured: true })
    await restartedClock.advance(200)
    await waitFor(() => second.cluster.status().activeLeader)
    await waitFor(() => second.lead.boardState().tasks['task-restart'] !== undefined)
    expect(second.lead.boardState().tasks['task-restart']).toMatchObject({
      title: 'Survive restart',
    })
    expect(second.lead.boardState().leadBinding).toMatchObject({
      nodeId: NODE_ID,
      sessionId: 'lead-session-1',
    })
    expect(second.cluster.status().ownerConfigured).toBe(true)
    await second.stop()
  })

  it('exposes the Host session adapter for open, stream and durable prompt delivery', async () => {
    const events = [
      { type: 'user/message', seq: 1, time: 1, data: { text: 'hello' } },
      { type: 'assistant/message', seq: 2, time: 2, data: { text: 'world' } },
    ]
    let flushed = 0
    let flushResult = true
    const prompts: unknown[] = []
    const liveSession = { id: 'lead-1', snapshotEvents: () => events }
    const sessions = {
      get: (sessionId: string) => (sessionId === 'lead-1' ? liveSession : undefined),
      flush: async () => {
        flushed += 1
        return flushResult
      },
    }
    const controller = {
      prompt: async (request: unknown) => {
        prompts.push(request)
        return { accepted: true as const }
      },
    }
    const host = createLeadSessionHost({
      sessions,
      controller: controller as never,
      sessionQuery: {
        readSession: async () => ({ events }),
      },
    })
    const opened = await host.open('lead-1')
    expect(opened.history).toEqual([
      { seq: 1, kind: 'user/message', payload: { text: 'hello' } },
      { seq: 2, kind: 'assistant/message', payload: { text: 'world' } },
    ])
    expect(opened.pendingQuestions).toEqual([])
    expect(opened.pendingApprovals).toEqual([])
    await expect(host.stream('lead-1', 1)).resolves.toEqual({
      events: [{ seq: 2, kind: 'assistant/message', payload: { text: 'world' } }],
      cursor: 2,
    })
    await expect(host.prompt('lead-1', 'continue', 'req-1')).resolves.toEqual({
      delivered: true,
      requestId: 'req-1',
    })
    expect(flushed).toBe(1)
    expect(prompts[0]).toMatchObject({
      requestId: 'req-1',
      sessionId: 'lead-1',
      mode: 'queue',
      content: [{ type: 'text', text: 'continue' }],
    })
    flushResult = false
    await expect(host.prompt('lead-1', 'again', 'req-2')).resolves.toMatchObject({
      delivered: false,
      requestId: 'req-2',
    })
    await expect(host.stream('cold-1', 0)).resolves.toEqual({
      events: [
        { seq: 1, kind: 'user/message', payload: { text: 'hello' } },
        { seq: 2, kind: 'assistant/message', payload: { text: 'world' } },
      ],
      cursor: 2,
    })
  })

  it('resolves Host defaults and rejects invalid configuration', () => {
    const config = resolveRemoteAgentsConfig({
      stateDir: 'state-dir',
      rpId: RP_ID,
      origin: ORIGIN,
      labels: ['a'],
      allowedWorkspaceRoots: ['root'],
      workspaces: [{ id: 'project', path: 'root/project' }],
    })
    expect(config).toMatchObject({
      stateDir: 'state-dir',
      rpId: RP_ID,
      origin: ORIGIN,
      hasOwnerUi: true,
      role: 'voter',
      allowedWorkspaceRoots: ['root'],
      workspaces: [{ id: 'project', path: 'root/project' }],
      maxConcurrentRuns: 4,
      labels: ['a'],
    })
    expect(config.defaultTimeBudgetMs).toBeGreaterThan(0)
    expect(config.defaultCostBudget).toBeGreaterThan(0)
    expect(() => resolveRemoteAgentsConfig({ role: 'leader' })).toThrow(/role/)
    expect(() => resolveRemoteAgentsConfig({ maxConcurrentRuns: 0 })).toThrow(/maxConcurrentRuns/)
    expect(() => resolveRemoteAgentsConfig({ workspaces: [{ id: 'bad id', path: 'x' }] })).toThrow(
      /workspaces/,
    )
  })

  it('applies the Host entry: starts the cluster service and registers orchestration tools with lifecycle cleanup', async () => {
    const stateDir = tempDir()
    const tools = toolRegistry()
    const effects: { label: string; dispose: () => void }[] = []
    const logger = { warn: vi.fn(), info: vi.fn() }
    const ctx = {
      get(name: string) {
        return name === 'tools' ? tools : undefined
      },
      effect(callback: () => () => void, label?: string) {
        const dispose = callback()
        effects.push({ label: label ?? '', dispose })
        return () => undefined
      },
      logger() {
        return logger
      },
    }
    await apply(ctx as never, {
      stateDir,
      rpId: RP_ID,
      origin: ORIGIN,
      nodeId: NODE_ID,
      clusterId: CLUSTER_ID,
      hasOwnerUi: true,
      role: 'voter',
    })
    expect(tools.registered.map((definition) => definition.name)).toEqual([
      ...REMOTE_AGENT_TOOL_NAMES,
    ])
    expect(effects.map((effect) => effect.label)).toEqual(
      expect.arrayContaining(['remote agents lifecycle', 'remote agents orchestration tools']),
    )
    expect(logger.warn).not.toHaveBeenCalled()
    const toolsEffect = effects.find(
      (effect) => effect.label === 'remote agents orchestration tools',
    )
    toolsEffect?.dispose()
    expect(tools.disposed).toEqual([...REMOTE_AGENT_TOOL_NAMES])
    for (const effect of effects) effect.dispose()
  })

  it('stays inert without the stable owner-authority origin and never registers tools', async () => {
    const tools = toolRegistry()
    const logger = { warn: vi.fn() }
    await apply(
      {
        get: (name: string) => (name === 'tools' ? tools : undefined),
        effect: () => () => undefined,
        logger: () => logger,
      } as never,
      { stateDir: tempDir() },
    )
    expect(tools.registered).toEqual([])
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('owner-authority origin'))
  })
})
