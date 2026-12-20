import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply as applyHost } from '../../src/host/index.ts'
import { workspaceStoreKey } from '../../src/host/runs.ts'
import {
  type StoredOwnerIntakeRecord,
  UNSUPPORTED_OWNER_TEXT_MESSAGE,
} from '../../src/host/runtime/owner-intake.ts'
import {
  OwnerIntakeFileStorage,
  ownerIntakeStateFile,
} from '../../src/host/runtime/owner-intake-storage.ts'

const fsFaults = vi.hoisted(() => ({
  holdOwnerIntakeRead: undefined as Promise<void> | undefined,
  onOwnerIntakeRead: undefined as (() => void) | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      const target = String(args[0]).replaceAll('\\', '/')
      const hold = fsFaults.holdOwnerIntakeRead
      if (hold !== undefined && target.endsWith('/runtime/owner-intake/state.json')) {
        fsFaults.onOwnerIntakeRead?.()
        await hold
      }
      return actual.readFile(...args)
    }) as typeof actual.readFile,
  }
})

const KEY = 'a'.repeat(64)
const HOST_KEY = Buffer.from(KEY, 'hex')
const OWNER_INTAKE_KEY = HostAuth.fromKey(HOST_KEY).runtimeJournalKey()
const cleanups: Array<() => void | Promise<void>> = []
const tempDirectories: string[] = []
const childProcesses: ChildProcess[] = []

afterEach(async () => {
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  fsFaults.holdOwnerIntakeRead = undefined
  fsFaults.onOwnerIntakeRead = undefined
  for (const child of childProcesses.splice(0)) {
    try {
      child.kill()
    } catch {
      // Already exited.
    }
  }
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  for (const directory of tempDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

async function tempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-owner-intake-'))
  tempDirectories.push(directory)
  return directory
}

async function gitWorkspace(): Promise<string> {
  const workspace = await tempDirectory()
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
  }
  git('init', '-b', 'main')
  git('config', 'core.autocrlf', 'false')
  git('config', 'user.name', 'owner-intake-test')
  git('config', 'user.email', 'owner-intake@example.test')
  await mkdir(join(workspace, 'openspec', 'changes', 'auth'), { recursive: true })
  await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
  await writeFile(
    join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'),
    '- [ ] 1.1 Task\n',
    'utf8',
  )
  git('add', '-A')
  git('commit', '-m', 'init')
  git('branch', 'automation/impl/auth')
  return workspace
}

function storageFor(workspace: string): OwnerIntakeFileStorage {
  return new OwnerIntakeFileStorage({
    workspaceId: workspaceStoreKey(workspace),
    file: ownerIntakeStateFile(workspace),
    key: () => OWNER_INTAKE_KEY,
  })
}

async function seedRecords(
  workspace: string,
  records: readonly StoredOwnerIntakeRecord[],
  payloads: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  const storage = storageFor(workspace)
  for (const [eventId, payload] of Object.entries(payloads)) {
    storage.remember(eventId, payload)
  }
  await storage.save(records)
  await storage.release()
}

function ownerInput(workspace: string, eventId = 'user:seed'): Record<string, unknown> {
  return {
    eventId,
    sourceKind: 'direct_owner_event',
    rootSessionId: 'session-1',
    originTurn: 1,
    workspaceId: workspace,
    repositoryId: workspace,
    text: 'Finish the authorized change.',
  }
}

type Listener = (...args: unknown[]) => unknown

interface TestAgent {
  readonly id: string
  readonly session: Record<string, unknown>
  readonly ctx: { readonly on: () => () => void }
  readonly steer: (message: unknown) => void
  readonly inbox: { readonly remove: (id: unknown) => boolean }
  readonly inject: () => void
}

interface TestHost {
  readonly ctx: Record<string, unknown>
  readonly agent: TestAgent
  readonly other: TestAgent
  readonly steers: Array<{ readonly agentId: string; readonly text: string }>
  readonly toolDefinitions: Array<Record<string, unknown>>
  emit(name: string, ...args: unknown[]): Promise<unknown>
  emitOnce(name: string, ...args: unknown[]): Promise<unknown>
  preExecute(
    agent: TestAgent,
    callId: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ readonly result: unknown; readonly nextCalled: boolean }>
  close(agent: TestAgent, turn: number): Promise<void>
  dispose(): void
}

function createHost(workspace: string): TestHost {
  const listeners = new Map<string, Listener[]>()
  const provided = new Map<string, unknown>()
  const disposers: Array<() => unknown> = []
  const steers: Array<{ readonly agentId: string; readonly text: string }> = []
  const toolDefinitions: Array<Record<string, unknown>> = []
  const makeAgent = (id: string): TestAgent => ({
    id,
    session: { id, header: { origin: 'root' as const, cwd: workspace } },
    ctx: { on: () => () => {} },
    steer: (message: unknown) => {
      const content = (message as { readonly content?: Array<{ readonly text?: string }> }).content
      steers.push({
        agentId: id,
        text: content?.map((block) => block.text ?? '').join('') ?? '',
      })
    },
    inbox: { remove: () => true },
    inject: () => {},
  })
  const agent = makeAgent('session-1')
  const other = makeAgent('session-2')
  const agentById = new Map<string, TestAgent>([
    [agent.id, agent],
    [other.id, other],
  ])
  const ctx: Record<string, unknown> = {
    get(name: string): unknown {
      if (name === 'agents') {
        return {
          get: (id: string) => agentById.get(String(id)),
          list: () => [agent, other],
        }
      }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => {},
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => {} } }
      if (name === 'tools') {
        return {
          get: (toolName: string) => toolDefinitions.find((entry) => entry.name === toolName),
          register: (definition: Record<string, unknown>) => {
            toolDefinitions.push(definition)
            return () => {}
          },
        }
      }
      if (name === 'systemPrompt') return { context: () => () => {} }
      if (name === 'commands') return { register: () => () => {} }
      if (provided.has(name)) return provided.get(name)
      return undefined
    },
    provide(name: string, value: unknown): void {
      provided.set(name, value)
    },
    on(name: string, listener: Listener): () => void {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {}
    },
    effect(callback: () => () => void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return () => {}
    },
  }
  const dispose = (): void => {
    for (const cleanup of disposers.splice(0).reverse()) {
      try {
        cleanup()
      } catch {
        // Cleanup failures must not mask the test result.
      }
    }
  }
  cleanups.push(dispose)
  const emitOnce = async (name: string, ...args: unknown[]): Promise<unknown> => {
    if (name === 'tools/pre-execute' || name === 'tools/execute') {
      const [payload, finalNext] = args
      let next: () => unknown = finalNext as () => unknown
      for (const listener of [...(listeners.get(name) ?? [])].reverse()) {
        const following = next
        next = () => listener(payload, following)
      }
      return await next()
    }
    let result: unknown
    for (const listener of listeners.get(name) ?? []) result = await listener(...args)
    return result
  }
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    for (let attempt = 0; attempt < 6000; attempt += 1) {
      const steerStart = steers.length
      const outcome = await emitOnce(name, ...args)
      const added = steers.slice(steerStart)
      const reason =
        typeof outcome === 'object' && outcome !== null && 'reason' in outcome
          ? String((outcome as { readonly reason?: unknown }).reason ?? '')
          : typeof outcome === 'string'
            ? outcome
            : ''
      const pendingSteer = added.some((steer) =>
        steer.text.includes('workflows state is being prepared'),
      )
      if (
        !pendingSteer &&
        !reason.includes('workflows state is being prepared') &&
        !reason.includes('workflows definitions are still loading')
      ) {
        return outcome
      }
      for (let index = steers.length - 1; index >= steerStart; index -= 1) {
        if (steers[index]?.text.includes('workflows state is being prepared')) {
          steers.splice(index, 1)
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    throw new Error(`${name} did not settle into a decision`)
  }
  const host: TestHost = {
    ctx,
    agent,
    other,
    steers,
    toolDefinitions,
    emit,
    emitOnce,
    async preExecute(agent, callId, name, args) {
      let nextCalled = false
      const result = await emit(
        'tools/pre-execute',
        { agent, callId, name, arguments: args },
        async () => {
          nextCalled = true
          return { kind: 'continue' }
        },
      )
      return { result, nextCalled }
    },
    async close(agent, turn) {
      await emit('agent/turn-stopping', { agent, turn })
    },
    dispose,
  }
  return host
}

function apply(host: TestHost, config: Record<string, unknown> = {}): void {
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
  applyHost(host.ctx as never, config)
}

function textsFor(host: TestHost, agentId: string): string {
  return host.steers
    .filter((steer) => steer.agentId === agentId)
    .map((steer) => steer.text)
    .join('\n')
}

function denialReason(result: unknown): string {
  if (typeof result !== 'object' || result === null) return ''
  return String((result as { readonly reason?: unknown }).reason ?? '')
}

describe('owner-intake host wiring', () => {
  it('blocks archive, merge, goal completion and close for a pending scope while other scopes proceed', async () => {
    const workspace = await gitWorkspace()
    await seedRecords(workspace, [
      {
        eventId: 'evt-pending',
        scopeId: 'session-1',
        status: 'pending',
        attempts: 1,
        nextAttemptAt: Date.now() + 600_000,
        lastError: 'execution-state lock timeout',
      },
    ])
    const host = createHost(workspace)
    apply(host)
    const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: workspace,
      encoding: 'utf8',
    }).trim()

    const archive = await host.preExecute(host.agent, 'archive-blocked', 'pwsh', {
      command: 'openspec archive auth',
    })
    expect(archive.nextCalled).toBe(false)
    expect(archive.result).toMatchObject({ kind: 'deny' })
    expect(denialReason(archive.result)).toContain('archive is refused')
    expect(denialReason(archive.result)).toContain('evt-pending')
    expect(denialReason(archive.result)).toContain('still pending')

    const merge = await host.preExecute(host.agent, 'merge-blocked', 'pwsh', {
      command: 'git merge automation/impl/auth',
    })
    expect(merge.nextCalled).toBe(false)
    expect(merge.result).toMatchObject({ kind: 'deny' })
    expect(denialReason(merge.result)).toContain('merge is refused')
    expect(denialReason(merge.result)).toContain('still pending')
    expect(
      execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim(),
    ).toBe(headBefore)
    await expect(readFile(join(workspace, '.git', 'MERGE_HEAD'), 'utf8')).rejects.toThrow()

    const goal = await host.preExecute(host.agent, 'goal-blocked', 'update_goal', {
      action: 'complete',
    })
    expect(goal.nextCalled).toBe(false)
    expect(goal.result).toMatchObject({ kind: 'deny' })
    expect(denialReason(goal.result)).toContain('goal completion is refused')
    expect(denialReason(goal.result)).toContain('still pending')

    await host.close(host.agent, 1)
    expect(textsFor(host, 'session-1')).toContain('close is refused')
    expect(textsFor(host, 'session-1')).toContain('still pending')

    const otherArchive = await host.preExecute(host.other, 'archive-other', 'pwsh', {
      command: 'openspec archive auth',
    })
    expect(otherArchive.nextCalled).toBe(false)
    expect(denialReason(otherArchive.result)).not.toContain('owner observation')
    expect(denialReason(otherArchive.result)).not.toContain('owner-intake')

    const otherMerge = await host.preExecute(host.other, 'merge-other', 'pwsh', {
      command: 'git merge automation/impl/auth',
    })
    expect(otherMerge.nextCalled).toBe(false)
    expect(denialReason(otherMerge.result)).not.toContain('owner observation')
    expect(denialReason(otherMerge.result)).not.toContain('owner-intake')

    const otherGoal = await host.preExecute(host.other, 'goal-other', 'update_goal', {
      action: 'complete',
    })
    expect(otherGoal.nextCalled).toBe(true)
    expect(otherGoal.result).toEqual({ kind: 'continue' })

    await host.close(host.other, 1)
    expect(textsFor(host, 'session-2')).not.toContain('owner observation')
    expect(textsFor(host, 'session-2')).not.toContain('owner-intake')
  })

  it('blocks protected actions for unresolved evidence without retrying the observation', async () => {
    const workspace = await gitWorkspace()
    await seedRecords(workspace, [
      {
        eventId: 'evt-unresolved',
        scopeId: 'session-1',
        status: 'unresolved',
        attempts: 0,
        nextAttemptAt: 0,
        lastError: 'invalid owner evidence: repository mismatch',
      },
    ])
    const host = createHost(workspace)
    apply(host)
    const execution = (host.ctx.get as (name: string) => unknown)('workflowsExecution') as {
      recordOwnerEvent?: unknown
    }
    let called = false
    execution.recordOwnerEvent = async () => {
      called = true
      return { status: 'ignored', reason: 'unexpected retry' }
    }

    const archive = await host.preExecute(host.agent, 'archive-unresolved', 'pwsh', {
      command: 'openspec archive auth',
    })
    expect(archive.nextCalled).toBe(false)
    expect(denialReason(archive.result)).toContain('unresolved and needs reconciliation')
    expect(denialReason(archive.result)).toContain('evt-unresolved')

    const merge = await host.preExecute(host.agent, 'merge-unresolved', 'pwsh', {
      command: 'git merge automation/impl/auth',
    })
    expect(merge.nextCalled).toBe(false)
    expect(denialReason(merge.result)).toContain('unresolved and needs reconciliation')

    const goal = await host.preExecute(host.agent, 'goal-unresolved', 'update_goal', {
      action: 'complete',
    })
    expect(goal.nextCalled).toBe(false)
    expect(denialReason(goal.result)).toContain('unresolved and needs reconciliation')

    await host.close(host.agent, 1)
    expect(textsFor(host, 'session-1')).toContain('unresolved and needs reconciliation')

    const otherGoal = await host.preExecute(host.other, 'goal-other', 'update_goal', {
      action: 'complete',
    })
    expect(otherGoal.nextCalled).toBe(true)
    expect(otherGoal.result).toEqual({ kind: 'continue' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(called).toBe(false)
  })

  it('unblocks protected actions after a durably loaded pending observation settles', async () => {
    const workspace = await gitWorkspace()
    const eventId = 'evt-settle'
    await seedRecords(
      workspace,
      [
        {
          eventId,
          scopeId: 'session-1',
          status: 'pending',
          attempts: 0,
          nextAttemptAt: Date.now() + 2_000,
        },
      ],
      { [eventId]: ownerInput(workspace) },
    )
    const host = createHost(workspace)
    apply(host)
    const execution = (host.ctx.get as (name: string) => unknown)('workflowsExecution') as {
      recordOwnerEvent: (input: unknown) => Promise<unknown>
    }
    let calls = 0
    let seen: unknown
    execution.recordOwnerEvent = async (input: unknown) => {
      calls += 1
      seen = input
      return { status: 'ignored', reason: 'continuous execution is disabled' }
    }

    const blocked = await host.preExecute(host.agent, 'goal-before', 'update_goal', {
      action: 'complete',
    })
    expect(blocked.nextCalled).toBe(false)
    expect(denialReason(blocked.result)).toContain('still pending')

    await host.close(host.agent, 1)
    expect(textsFor(host, 'session-1')).toContain('still pending')

    await waitUntil(() => calls > 0, 10_000)
    expect(seen).toMatchObject({ eventId: 'user:seed', sourceKind: 'direct_owner_event' })

    let settled: { readonly result: unknown; readonly nextCalled: boolean } | undefined
    await waitUntil(async () => {
      settled = await host.preExecute(host.agent, 'goal-after', 'update_goal', {
        action: 'complete',
      })
      return settled.result !== undefined && denialReason(settled.result) === ''
    }, 10_000)
    expect(settled?.nextCalled).toBe(true)
    expect(settled?.result).toEqual({ kind: 'continue' })
    expect(calls).toBe(1)

    const archive = await host.preExecute(host.agent, 'archive-after', 'pwsh', {
      command: 'openspec archive auth',
    })
    expect(denialReason(archive.result)).not.toContain('still pending')
    expect(denialReason(archive.result)).not.toContain('owner-intake')
    const persisted = JSON.parse(await readFile(ownerIntakeStateFile(workspace), 'utf8')) as {
      readonly records: unknown[]
      readonly payloads: Record<string, unknown>
    }
    expect(persisted.records).toEqual([])
    expect(persisted.payloads).toEqual({})
  })

  it('fails closed when the durable owner-intake state is unreadable or tampered', async () => {
    const workspace = await gitWorkspace()
    const file = ownerIntakeStateFile(workspace)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, '{"v":1,"records":[]}', 'utf8')
    const host = createHost(workspace)
    apply(host)
    const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: workspace,
      encoding: 'utf8',
    }).trim()

    for (const [agent, callId] of [
      [host.agent, 'archive-corrupt'],
      [host.other, 'archive-corrupt-other'],
    ] as const) {
      const archive = await host.preExecute(agent, callId, 'pwsh', {
        command: 'openspec archive auth',
      })
      expect(archive.nextCalled).toBe(false)
      expect(archive.result).toMatchObject({ kind: 'deny' })
      expect(denialReason(archive.result)).toContain('owner-intake state')
      expect(denialReason(archive.result)).toContain('unreadable')
    }
    const merge = await host.preExecute(host.agent, 'merge-corrupt', 'pwsh', {
      command: 'git merge automation/impl/auth',
    })
    expect(merge.nextCalled).toBe(false)
    expect(denialReason(merge.result)).toContain('owner-intake state')
    expect(
      execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim(),
    ).toBe(headBefore)
    const goal = await host.preExecute(host.agent, 'goal-corrupt', 'update_goal', {
      action: 'complete',
    })
    expect(goal.nextCalled).toBe(false)
    expect(denialReason(goal.result)).toContain('owner-intake state')
    await host.close(host.agent, 1)
    expect(textsFor(host, 'session-1')).toContain('owner-intake state')

    // A validly signed file with altered bytes is a tamper failure, not an empty store.
    const signedWorkspace = await tempDirectory()
    const storage = storageFor(signedWorkspace)
    await storage.save([])
    await storage.release()
    const valid = await readFile(ownerIntakeStateFile(signedWorkspace), 'utf8')
    await writeFile(
      ownerIntakeStateFile(signedWorkspace),
      valid.replace('"records":[]', '"records":[{"eventId":"forged"}]'),
      'utf8',
    )
    await expect(storageFor(signedWorkspace).load()).rejects.toThrow(/integrity validation/u)
  })

  it('never allows a protected action while a slow durable load is still pending', async () => {
    const workspace = await gitWorkspace()
    await seedRecords(workspace, [
      {
        eventId: 'evt-loaded-pending',
        scopeId: 'session-1',
        status: 'pending',
        attempts: 1,
        nextAttemptAt: Date.now() + 600_000,
      },
    ])
    let release!: () => void
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    fsFaults.holdOwnerIntakeRead = hold
    const host = createHost(workspace)
    apply(host)
    await new Promise((resolve) => setTimeout(resolve, 100))

    let goalNext = false
    const duringLoad = await host.emitOnce(
      'tools/pre-execute',
      {
        agent: host.agent,
        callId: 'goal-during-load',
        name: 'update_goal',
        arguments: { action: 'complete' },
      },
      async () => {
        goalNext = true
        return { kind: 'continue' }
      },
    )
    expect(goalNext).toBe(false)
    expect(duringLoad).toMatchObject({ kind: 'deny' })
    expect(denialReason(duringLoad)).toContain('workflows state is being prepared')

    await host.emitOnce('agent/turn-stopping', { agent: host.agent, turn: 1 })
    expect(textsFor(host, 'session-1')).toContain('workflows state is being prepared')
    expect(textsFor(host, 'session-1')).not.toContain('approved')

    release()
    fsFaults.holdOwnerIntakeRead = undefined
    host.steers.splice(0)
    const afterLoad = await host.preExecute(host.agent, 'goal-after-load', 'update_goal', {
      action: 'complete',
    })
    expect(afterLoad.nextCalled).toBe(false)
    expect(afterLoad.result).toMatchObject({ kind: 'deny' })
    expect(denialReason(afterLoad.result)).toContain('evt-loaded-pending')
    expect(denialReason(afterLoad.result)).toContain('still pending')
    await host.close(host.agent, 1)
    expect(textsFor(host, 'session-1')).toContain('still pending')
  })

  it('keeps payloads remembered while an existing signed state is loading', async () => {
    const workspace = await tempDirectory()
    const seed = storageFor(workspace)
    seed.remember('evt-old', { old: true })
    await seed.save([
      {
        eventId: 'evt-old',
        scopeId: 'session-2',
        status: 'pending',
        attempts: 0,
        nextAttemptAt: Date.now() + 600_000,
      },
    ])
    await seed.release()
    let readStarted!: () => void
    const started = new Promise<void>((resolve) => {
      readStarted = resolve
    })
    fsFaults.onOwnerIntakeRead = () => readStarted()
    let releaseRead!: () => void
    fsFaults.holdOwnerIntakeRead = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    const storage = storageFor(workspace)
    const loading = storage.load()
    await started
    storage.remember('evt-new', { fresh: true })
    releaseRead()
    fsFaults.holdOwnerIntakeRead = undefined
    fsFaults.onOwnerIntakeRead = undefined
    const records = await loading
    expect(records.map((record) => record.eventId)).toEqual(['evt-old'])
    expect(storage.payloadOf('evt-old')).toEqual({ old: true })
    expect(storage.payloadOf('evt-new')).toEqual({ fresh: true })
    await storage.save([
      ...records,
      {
        eventId: 'evt-new',
        scopeId: 'session-1',
        status: 'pending',
        attempts: 0,
        nextAttemptAt: Date.now() + 600_000,
      },
    ])
    await storage.release()
    const verify = storageFor(workspace)
    expect((await verify.load()).map((record) => record.eventId).sort()).toEqual([
      'evt-new',
      'evt-old',
    ])
    expect(verify.payloadOf('evt-new')).toEqual({ fresh: true })
    expect(verify.payloadOf('evt-old')).toEqual({ old: true })
    await verify.release()
  })

  it('keeps a cold-start owner payload remembered during load and replays it after load', async () => {
    const workspace = await gitWorkspace()
    await seedRecords(
      workspace,
      [
        {
          eventId: 'evt-loaded-old',
          scopeId: 'session-2',
          status: 'pending',
          attempts: 0,
          nextAttemptAt: Date.now() + 600_000,
        },
      ],
      { 'evt-loaded-old': ownerInput(workspace, 'user:old') },
    )
    let readStarted!: () => void
    const started = new Promise<void>((resolve) => {
      readStarted = resolve
    })
    fsFaults.onOwnerIntakeRead = () => readStarted()
    let releaseRead!: () => void
    fsFaults.holdOwnerIntakeRead = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    const host = createHost(workspace)
    apply(host, {
      continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
    })
    await started
    const execution = (host.ctx.get as (name: string) => unknown)('workflowsExecution') as {
      recordOwnerEvent: (input: unknown) => Promise<unknown>
    }
    let calls = 0
    let seen: unknown
    execution.recordOwnerEvent = async (input: unknown) => {
      calls += 1
      seen = input
      return { status: 'ignored', reason: 'continuous execution is disabled' }
    }
    await runPreStep(host, host.agent, 1, [
      { type: 'turn/start', data: { turn: 1 } },
      {
        type: 'user/message',
        seq: 7,
        data: { source: { kind: 'user' }, turn: 1, text: 'Please inspect the workspace.' },
      },
    ])
    releaseRead()
    fsFaults.holdOwnerIntakeRead = undefined
    fsFaults.onOwnerIntakeRead = undefined
    await waitUntil(() => calls > 0, 10_000)
    expect(seen).toMatchObject({ eventId: 'user:7', text: 'Please inspect the workspace.' })
    await waitUntil(async () => {
      const result = await host.preExecute(host.agent, 'goal-cold-start', 'update_goal', {
        action: 'complete',
      })
      return result.nextCalled
    }, 10_000)
    const otherGoal = await host.preExecute(host.other, 'goal-old-pending', 'update_goal', {
      action: 'complete',
    })
    expect(otherGoal.nextCalled).toBe(false)
    expect(denialReason(otherGoal.result)).toContain('evt-loaded-old')
    expect(denialReason(otherGoal.result)).toContain('still pending')
  })

  it('lets ordinary owner prose settle without blocking while invalid evidence stays unresolved', async () => {
    const workspace = await gitWorkspace()
    const host = createHost(workspace)
    apply(host, {
      continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
    })
    await runPreStep(host, host.agent, 1, [
      { type: 'turn/start', data: { turn: 1 } },
      {
        type: 'user/message',
        seq: 1,
        data: { source: { kind: 'user' }, turn: 1, text: 'Please explain the current task.' },
      },
    ])
    await waitUntil(async () => {
      const result = await host.preExecute(host.agent, 'goal-prose', 'update_goal', {
        action: 'complete',
      })
      return result.nextCalled
    }, 15_000)
    await host.close(host.agent, 1)
    expect(textsFor(host, 'session-1')).not.toContain('unresolved and needs reconciliation')

    await runPreStep(host, host.agent, 2, [
      { type: 'turn/start', data: { turn: 2 } },
      {
        type: 'user/message',
        seq: 2,
        data: {
          source: { kind: 'user' },
          turn: 2,
          text: '/openspec-apply-change missing-change',
        },
      },
    ])
    await waitUntil(async () => {
      const result = await host.preExecute(host.agent, 'goal-invalid', 'update_goal', {
        action: 'complete',
      })
      return denialReason(result.result).includes('unresolved and needs reconciliation')
    }, 15_000)
    await host.close(host.agent, 2)
    expect(textsFor(host, 'session-1')).toContain('unresolved and needs reconciliation')
  })

  it('refuses close with a steer when the host key is unavailable', async () => {
    const workspace = await gitWorkspace()
    process.env.DSH_WORKFLOWS_HOST_KEY = 'not-a-valid-host-key'
    const host = createHost(workspace)
    applyHost(host.ctx as never, {})
    await host.close(host.agent, 1)
    const text = textsFor(host, 'session-1')
    expect(text).not.toBe('')
    expect(text).toContain('close is refused')
    expect(text).toMatch(/host key|owner-intake state/u)
  })

  it('blocks integration_integrate without authorizing or merging for a blocked root owner queue', async () => {
    for (const mode of ['pending', 'unresolved', 'corrupt'] as const) {
      const workspace = await gitWorkspace()
      if (mode === 'pending') {
        await seedRecords(workspace, [
          {
            eventId: 'evt-int-pending',
            scopeId: 'session-1',
            status: 'pending',
            attempts: 0,
            nextAttemptAt: Date.now() + 600_000,
          },
        ])
      } else if (mode === 'unresolved') {
        await seedRecords(workspace, [
          {
            eventId: 'evt-int-unresolved',
            scopeId: 'session-1',
            status: 'unresolved',
            attempts: 0,
            nextAttemptAt: 0,
            lastError: 'invalid owner evidence',
          },
        ])
      } else {
        const file = ownerIntakeStateFile(workspace)
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, 'corrupt owner-intake state', 'utf8')
      }
      const host = createHost(workspace)
      apply(host)
      await waitUntil(async () => {
        const result = await host.preExecute(host.agent, `intake-ready-${mode}`, 'update_goal', {
          action: 'complete',
        })
        return mode === 'corrupt'
          ? denialReason(result.result).includes('owner-intake state')
          : denialReason(result.result).includes('evt-int-')
      }, 15_000)
      const execution = (host.ctx.get as (name: string) => unknown)('workflowsExecution') as {
        integrateQueuedChange?: (...args: unknown[]) => Promise<unknown>
      }
      let managerCalled = false
      execution.integrateQueuedChange = async () => {
        managerCalled = true
        return { ok: false, code: 'STUB', reason: 'stub', returnedToLead: true }
      }
      const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: workspace,
        encoding: 'utf8',
      }).trim()
      const tool = workflowsTool(host)
      const result = await tool.execute(
        { action: 'integration_integrate', change: 'auth', base: 'main' },
        { agent: host.agent },
      )
      const text = String(result.text)
      expect(text).toContain(
        mode === 'pending'
          ? 'OWNER_INTAKE_PENDING'
          : mode === 'unresolved'
            ? 'OWNER_INTAKE_UNRESOLVED'
            : 'OWNER_INTAKE_UNAVAILABLE',
      )
      expect(text).toContain('integration merge is refused')
      expect(managerCalled).toBe(false)
      expect(
        execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim(),
      ).toBe(headBefore)
      await expect(readFile(join(workspace, '.git', 'MERGE_HEAD'), 'utf8')).rejects.toThrow()
    }
  })

  it('rechecks the root owner queue immediately before integration merge authorization', async () => {
    const workspace = await gitWorkspace()
    const host = createHost(workspace)
    apply(host, {
      continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
    })
    await waitUntil(async () => {
      const result = await host.preExecute(host.agent, 'goal-ready', 'update_goal', {
        action: 'complete',
      })
      return result.nextCalled
    }, 15_000)
    const execution = (host.ctx.get as (name: string) => unknown)('workflowsExecution') as {
      recordOwnerEvent: (input: unknown) => Promise<unknown>
      integrateQueuedChange: (
        workspace: string,
        input: {
          authorize: (request: {
            workspace: string
            change: string
            branch: string
            base: string
          }) => Promise<{ readonly ok: boolean; readonly reason?: string }>
        },
      ) => Promise<unknown>
    }
    let firstAttempt!: () => void
    const attempted = new Promise<void>((resolve) => {
      firstAttempt = resolve
    })
    execution.recordOwnerEvent = async () => {
      firstAttempt()
      return { status: 'ignored', reason: 'execution-state lock timeout', retryable: true }
    }
    execution.integrateQueuedChange = async (_workspace, input) => {
      await runPreStep(host, host.agent, 1, [
        { type: 'turn/start', data: { turn: 1 } },
        {
          type: 'user/message',
          seq: 1,
          data: { source: { kind: 'user' }, turn: 1, text: '/openspec-apply-change auth' },
        },
      ])
      await attempted
      await new Promise((resolve) => setTimeout(resolve, 30))
      const authorized = await input.authorize({
        workspace,
        change: 'auth',
        branch: 'automation/impl/auth',
        base: 'main',
      })
      return {
        ok: false,
        code: authorized.ok ? 'AUTHORIZE_CALLED' : 'AUTHORIZE_DENIED',
        reason: authorized.reason ?? '',
        returnedToLead: true,
        failedChange: 'auth',
      }
    }
    const tool = workflowsTool(host)
    const result = await tool.execute(
      { action: 'integration_integrate', change: 'auth', base: 'main' },
      { agent: host.agent },
    )
    expect(String(result.text)).toContain('integration merge is refused')
    expect(String(result.text)).toContain('still pending')
  })

  it('fences a second host process from overwriting another live owner queue', async () => {
    const workspace = await tempDirectory()
    const bundleDirectory = await tempDirectory()
    const bundle = join(bundleDirectory, 'intake-child.mjs')
    buildSync({
      stdin: {
        contents: `
import { OwnerIntakeFileStorage } from '../../src/host/runtime/owner-intake-storage.ts'
const [mode, file, workspaceId, keyHex, eventId, scopeId] = process.argv.slice(2)
const key = Buffer.from(keyHex ?? '', 'hex')
const storage = new OwnerIntakeFileStorage({ workspaceId, file, key: () => key })
const payload = (id) => ({ eventId: id, sourceKind: 'direct_owner_event', rootSessionId: scopeId, originTurn: 1, workspaceId, repositoryId: workspaceId })
const send = (message) => process.send === undefined ? undefined : new Promise((resolve) => process.send(message, () => resolve(undefined)))
if (mode === 'owner') {
  const records = await storage.load()
  storage.remember(eventId, payload(eventId))
  await storage.save([...records, { eventId, scopeId, status: 'pending', attempts: 0, nextAttemptAt: Date.now() + 600000 }])
  await send({ type: 'ready', pid: process.pid })
  setInterval(() => {}, 1000)
} else {
  let blocked = false
  let blockedMessage = ''
  try { await storage.load() } catch (error) { blocked = true; blockedMessage = error instanceof Error ? error.message : String(error) }
  await send({ type: 'attempt', blocked, blockedMessage })
  process.on('message', async (message) => {
    if (message?.type === 'retry') {
      const records = await storage.load()
      storage.remember(eventId, payload(eventId))
      await storage.save([...records, { eventId, scopeId, status: 'pending', attempts: 0, nextAttemptAt: Date.now() + 600000 }])
      await send({ type: 'retried', records: records.map((record) => record.eventId), firstPayload: storage.payloadOf(records[0]?.eventId ?? ''), ownPayload: storage.payloadOf(eventId) })
      await storage.release()
      await send({ type: 'released' })
      process.exit(0)
    }
  })
}
`,
        resolveDir: dirname(fileURLToPath(import.meta.url)),
        loader: 'ts',
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node24',
      outfile: bundle,
      logLevel: 'silent',
    })
    const args = [bundle]
    const spawnRole = async (mode: string, eventId: string): Promise<BundleChild> => {
      const child = spawn(
        process.execPath,
        [
          ...args,
          mode,
          ownerIntakeStateFile(workspace),
          workspaceStoreKey(workspace),
          OWNER_INTAKE_KEY.toString('hex'),
          eventId,
          `scope-${mode}`,
        ],
        { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true },
      )
      childProcesses.push(child)
      return watchBundleChild(child)
    }
    const owner = await spawnRole('owner', 'evt-owner')
    const ownerReady = await owner.waitFor('ready')
    expect(ownerReady.pid).toBe(owner.child.pid)
    const contender = await spawnRole('contender', 'evt-contender')
    const attempt = await contender.waitFor('attempt')
    expect(attempt.blocked).toBe(true)
    expect(String(attempt.blockedMessage)).toContain('another live host process')
    owner.child.kill()
    await new Promise<void>((resolve) => owner.child.once('exit', () => resolve()))
    contender.send({ type: 'retry' })
    const retried = await contender.waitFor('retried')
    expect(retried.records).toEqual(['evt-owner'])
    expect(retried.ownPayload).toMatchObject({ eventId: 'evt-contender' })
    await contender.waitFor('released')
    const verify = storageFor(workspace)
    const records = await verify.load()
    expect(records.map((record) => record.eventId).sort()).toEqual(['evt-contender', 'evt-owner'])
    expect(verify.payloadOf('evt-owner')).toMatchObject({ eventId: 'evt-owner' })
    expect(verify.payloadOf('evt-contender')).toMatchObject({ eventId: 'evt-contender' })
    await verify.release()
  }, 30_000)

  it('retries ownership in a second process and applies its queued event after the first exits', async () => {
    const workspace = await tempDirectory()
    const bundle = await buildTestBundle(`
import { OwnerIntakeFileStorage } from '../../src/host/runtime/owner-intake-storage.ts'
import { OwnerIntakeRetry } from '../../src/host/runtime/owner-intake.ts'
import { ProjectionStore } from '../../src/host/runtime/projections.ts'
const [mode, file, workspaceId, keyHex, eventId, scopeId] = process.argv.slice(2)
const storage = new OwnerIntakeFileStorage({ workspaceId, file, key: () => Buffer.from(keyHex ?? '', 'hex') })
const send = (message) => process.send === undefined ? undefined : new Promise((resolve) => process.send(message, () => resolve(undefined)))
const payload = (id) => ({ eventId: id, sourceKind: 'direct_owner_event', rootSessionId: 'session-1', originTurn: 1, workspaceId, repositoryId: workspaceId })
if (mode === 'owner') {
  const records = await storage.load()
  storage.remember('evt-owner-first', payload('evt-owner-first'))
  await storage.save([...records, { eventId: 'evt-owner-first', scopeId: 'scope-owner', status: 'pending', attempts: 0, nextAttemptAt: Date.now() + 600000 }])
  await send({ type: 'ready', pid: process.pid })
  process.on('message', async (message) => {
    if (message?.type === 'release') {
      await storage.release()
      await send({ type: 'released' })
      process.exit(0)
    }
  })
  setInterval(() => {}, 1000)
} else {
  let applied = 0
  setInterval(() => {}, 1000)
  const intake = new OwnerIntakeRetry({
    workspaceId,
    projections: new ProjectionStore(),
    storage,
    baseDelayMs: 20,
    maxDelayMs: 50,
    apply: async (observation) => {
      applied += 1
      await send({ type: 'applied', eventId: observation.eventId, applied })
      return { status: 'applied' }
    },
  })
  void intake.start()
  await send({ type: 'waiting', blocked: intake.checkProtected(scopeId) })
  const result = await intake.submit({ eventId, scopeId })
  await send({ type: 'submitted', result })
  process.on('message', async (message) => {
    if (message?.type === 'finish') {
      await intake.dispose()
      await storage.release()
      await send({ type: 'released' })
      process.exit(0)
    }
  })
}
`)
    const args = [
      ownerIntakeStateFile(workspace),
      workspaceStoreKey(workspace),
      OWNER_INTAKE_KEY.toString('hex'),
      'evt-second',
      'scope-second',
    ]
    const owner = await spawnTestChild(bundle, ['owner', ...args])
    await owner.waitFor('ready')
    const waiting = await spawnTestChild(bundle, ['waiting', ...args])
    const blocked = await waiting.waitFor('waiting')
    expect(blocked.blocked).toMatchObject({
      allowed: false,
      reason: 'owner_intake_unavailable',
      retryable: true,
    })
    await new Promise((resolve) => setTimeout(resolve, 80))
    owner.send({ type: 'release' })
    await owner.waitFor('released')
    await new Promise<void>((resolve) => owner.child.once('exit', () => resolve()))
    const submitted = await waiting.waitFor('submitted', 15_000)
    expect(submitted.result).toMatchObject({
      ok: true,
      duplicate: false,
      status: 'pending',
      durable: true,
    })
    const applied = await waiting.waitFor('applied', 15_000)
    expect(applied).toMatchObject({ eventId: 'evt-second' })
    waiting.send({ type: 'finish' })
    await waiting.waitFor('released', 15_000)
    await new Promise<void>((resolve) => waiting.child.once('exit', () => resolve()))
    const verify = storageFor(workspace)
    const records = await verify.load()
    expect(records.map((record) => record.eventId)).toEqual(['evt-owner-first'])
    expect(verify.payloadOf('evt-owner-first')).toMatchObject({ eventId: 'evt-owner-first' })
    expect(verify.payloadOf('evt-second')).toBeUndefined()
    await verify.release()
  }, 30_000)

  it('lets only one contender take over a dead owner queue', async () => {
    const bundle = await buildTestBundle(`
import { OwnerIntakeFileStorage } from '../../src/host/runtime/owner-intake-storage.ts'
const [mode, file, workspaceId, keyHex, eventId, scopeId] = process.argv.slice(2)
const storage = new OwnerIntakeFileStorage({ workspaceId, file, key: () => Buffer.from(keyHex ?? '', 'hex') })
const send = (message) => process.send === undefined ? undefined : new Promise((resolve) => process.send(message, () => resolve(undefined)))
const payload = (id) => ({ eventId: id, sourceKind: 'direct_owner_event', rootSessionId: 'session-1', originTurn: 1, workspaceId, repositoryId: workspaceId })
if (mode === 'owner') {
  await storage.save(await storage.load())
  await send({ type: 'ready', pid: process.pid })
  setInterval(() => {}, 1000)
} else {
  process.on('message', async (message) => {
    if (message?.type !== 'go') return
    try {
      await storage.load()
    } catch (error) {
      await send({ type: 'result', won: false, retryable: error?.retryable === true, message: error instanceof Error ? error.message : String(error) })
      return
    }
    storage.remember(eventId, payload(eventId))
    await storage.save([{ eventId, scopeId, status: 'pending', attempts: 0, nextAttemptAt: Date.now() + 600000 }])
    await send({ type: 'result', won: true })
    process.on('message', async (next) => {
      if (next?.type === 'release') {
        await storage.release()
        await send({ type: 'released' })
        process.exit(0)
      }
    })
    setInterval(() => {}, 1000)
  })
  await send({ type: 'ready' })
  setInterval(() => {}, 1000)
}
`)
    for (let round = 0; round < 3; round += 1) {
      const workspace = await tempDirectory()
      const args = [
        ownerIntakeStateFile(workspace),
        workspaceStoreKey(workspace),
        OWNER_INTAKE_KEY.toString('hex'),
      ]
      const owner = await spawnTestChild(bundle, ['owner', ...args, 'evt-owner', 'scope-owner'])
      await owner.waitFor('ready')
      owner.child.kill()
      await new Promise<void>((resolve) => owner.child.once('exit', () => resolve()))
      const first = await spawnTestChild(bundle, ['contend', ...args, 'evt-a', 'scope-a'])
      const second = await spawnTestChild(bundle, ['contend', ...args, 'evt-b', 'scope-b'])
      await Promise.all([first.waitFor('ready'), second.waitFor('ready')])
      first.send({ type: 'go' })
      second.send({ type: 'go' })
      const results = await Promise.all([first.waitFor('result'), second.waitFor('result')])
      const winners = results.filter((result) => result.won === true)
      const losers = results.filter((result) => result.won === false)
      expect(winners).toHaveLength(1)
      expect(losers).toHaveLength(1)
      expect(losers[0]?.retryable).toBe(true)
      const winner = results[0]?.won === true ? first : second
      const loser = winner === first ? second : first
      winner.send({ type: 'release' })
      await winner.waitFor('released')
      await new Promise<void>((resolve) => winner.child.once('exit', () => resolve()))
      loser.child.kill()
      const verify = storageFor(workspace)
      const records = await verify.load()
      expect(records).toHaveLength(1)
      const winnerEventId = String(records[0]?.eventId)
      expect(['evt-a', 'evt-b']).toContain(winnerEventId)
      expect(verify.payloadOf(winnerEventId)).toMatchObject({ eventId: winnerEventId })
      await verify.release()
    }
  }, 30_000)

  it('reclassifies legacy signed unsupported unresolved records as non-blocking on load', async () => {
    const workspace = await gitWorkspace()
    await seedRecords(workspace, [
      {
        eventId: 'evt-legacy-prose',
        scopeId: 'session-1',
        status: 'unresolved',
        attempts: 0,
        nextAttemptAt: 0,
        lastError: UNSUPPORTED_OWNER_TEXT_MESSAGE,
      },
    ])
    const host = createHost(workspace)
    apply(host)
    const goal = await host.preExecute(host.agent, 'goal-legacy-prose', 'update_goal', {
      action: 'complete',
    })
    expect(goal.result).toEqual({ kind: 'continue' })
    expect(goal.nextCalled).toBe(true)
    await host.close(host.agent, 1)
    expect(textsFor(host, 'session-1')).not.toContain('unresolved and needs reconciliation')
    const persisted = JSON.parse(await readFile(ownerIntakeStateFile(workspace), 'utf8')) as {
      readonly records: unknown[]
      readonly payloads: Record<string, unknown>
    }
    expect(persisted.records).toEqual([])
    expect(persisted.payloads).toEqual({})

    const other = await gitWorkspace()
    await seedRecords(other, [
      {
        eventId: 'evt-invalid-evidence',
        scopeId: 'session-1',
        status: 'unresolved',
        attempts: 0,
        nextAttemptAt: 0,
        lastError: 'invalid owner evidence: repository mismatch',
      },
    ])
    const otherHost = createHost(other)
    apply(otherHost)
    const blocked = await otherHost.preExecute(
      otherHost.agent,
      'goal-invalid-evidence',
      'update_goal',
      {
        action: 'complete',
      },
    )
    expect(blocked.nextCalled).toBe(false)
    expect(denialReason(blocked.result)).toContain('unresolved and needs reconciliation')
  })
})

async function waitUntil(
  check: () => boolean | Promise<boolean>,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition did not settle in time')
}

async function runPreStep(
  host: TestHost,
  agent: TestAgent,
  turn: number,
  events: readonly unknown[],
  once = false,
): Promise<void> {
  ;(agent.session as { snapshotEvents?: () => unknown }).snapshotEvents = () => events
  const payload = {
    agent,
    turn,
    step: 1,
    messages: [],
    signal: new AbortController().signal,
    modelSelection: { provider: 'p', model: 'm' },
  }
  const next = async (): Promise<{ readonly kind: 'continue' }> => ({ kind: 'continue' })
  if (once) await host.emitOnce('agent/pre-step', payload, next)
  else await host.emit('agent/pre-step', payload, next)
}

function workflowsTool(host: TestHost): {
  execute(
    args: Record<string, unknown>,
    context: { readonly agent: unknown },
  ): Promise<{ readonly text?: unknown }>
} {
  const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows')
  if (tool === undefined) throw new Error('the workflows tool was not registered')
  return tool as unknown as {
    execute(
      args: Record<string, unknown>,
      context: { readonly agent: unknown },
    ): Promise<{ readonly text?: unknown }>
  }
}

interface BundleChild {
  readonly child: ChildProcess
  waitFor(type: string, timeoutMs?: number): Promise<Record<string, unknown>>
  send(message: Record<string, unknown>): void
}

async function buildTestBundle(source: string): Promise<string> {
  const directory = await tempDirectory()
  const outfile = join(directory, 'child.mjs')
  buildSync({
    stdin: {
      contents: source,
      resolveDir: dirname(fileURLToPath(import.meta.url)),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    outfile,
    logLevel: 'silent',
  })
  return outfile
}

async function spawnTestChild(bundle: string, args: readonly string[]): Promise<BundleChild> {
  const child = spawn(process.execPath, [bundle, ...args], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  })
  childProcesses.push(child)
  return watchBundleChild(child)
}

function watchBundleChild(child: ChildProcess): BundleChild {
  const messages: Array<Record<string, unknown>> = []
  const waiters: Array<{
    readonly type: string
    readonly resolve: (message: Record<string, unknown>) => void
    readonly reject: (error: Error) => void
    readonly timer: ReturnType<typeof setTimeout>
  }> = []
  let stderr = ''
  let exitCode: number | null | undefined
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk
  })
  child.on('message', (raw: unknown) => {
    if (typeof raw !== 'object' || raw === null) return
    const message = raw as Record<string, unknown>
    messages.push(message)
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index]
      if (waiter === undefined || waiter.type !== message.type) continue
      waiters.splice(index, 1)
      clearTimeout(waiter.timer)
      waiter.resolve(message)
    }
  })
  child.on('exit', (code) => {
    exitCode = code
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error(`child exited (${String(code)}) before ${waiter.type}: ${stderr}`))
    }
  })
  return {
    child,
    waitFor(type, timeoutMs = 10_000) {
      const existing = messages.find((message) => message.type === type)
      if (existing !== undefined) return Promise.resolve(existing)
      if (exitCode !== undefined) {
        return Promise.reject(
          new Error(`child already exited (${String(exitCode)}) before ${type}: ${stderr}`),
        )
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = waiters.findIndex((entry) => entry.timer === timer)
          if (index >= 0) waiters.splice(index, 1)
          reject(new Error(`timed out waiting for child message ${type}: ${stderr}`))
        }, timeoutMs)
        waiters.push({ type, resolve, reject, timer })
      })
    },
    send(message) {
      child.send(message)
    },
  }
}
