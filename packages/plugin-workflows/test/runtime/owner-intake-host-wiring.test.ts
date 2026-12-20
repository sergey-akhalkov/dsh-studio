import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply as applyHost } from '../../src/host/index.ts'
import { workspaceStoreKey } from '../../src/host/runs.ts'
import type { StoredOwnerIntakeRecord } from '../../src/host/runtime/owner-intake.ts'
import {
  OwnerIntakeFileStorage,
  ownerIntakeStateFile,
} from '../../src/host/runtime/owner-intake-storage.ts'

const fsFaults = vi.hoisted(() => ({
  holdOwnerIntakeRead: undefined as Promise<void> | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      const target = String(args[0]).replaceAll('\\', '/')
      const hold = fsFaults.holdOwnerIntakeRead
      if (hold !== undefined && target.endsWith('/runtime/owner-intake/state.json')) {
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

afterEach(async () => {
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  fsFaults.holdOwnerIntakeRead = undefined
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
      if (name === 'tools') return { get: () => undefined, register: () => () => {} }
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

function apply(host: TestHost): void {
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
  applyHost(host.ctx as never, {})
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
