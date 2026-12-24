import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostAuth } from '../../src/host/host-auth.ts'
import { apply as applyHost } from '../../src/host/index.ts'
import { workspaceStoreKey } from '../../src/host/runs.ts'
import { ObservedOwnerIntakeRetry } from '../../src/host/runtime/integration-owner-intake.ts'
import type { StoredOwnerIntakeRecord } from '../../src/host/runtime/owner-intake.ts'
import { ownerIntakeIncomingFile } from '../../src/host/runtime/owner-intake-incoming.ts'
import {
  OwnerIntakeFileStorage,
  ownerIntakeStateFile,
} from '../../src/host/runtime/owner-intake-storage.ts'
import { ProjectionStore } from '../../src/host/runtime/projections.ts'
import {
  type CloseTracker,
  createCloseTracker,
  emitWithCloseRetry,
  withCloseTracker,
} from '../close-state-signal.ts'

const KEY = 'a'.repeat(64)
const OWNER_INTAKE_KEY = HostAuth.fromKey(Buffer.from(KEY, 'hex')).runtimeJournalKey()
const cleanups: Array<() => void | Promise<void>> = []
const tempDirectories: string[] = []

afterEach(async () => {
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  for (const directory of tempDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

async function tempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-owner-intake-lock-'))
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
  for (const [eventId, payload] of Object.entries(payloads)) storage.remember(eventId, payload)
  await storage.save(records)
  await storage.release()
}

function ownerInput(workspace: string, eventId = 'user:7'): Record<string, unknown> {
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

async function waitUntil(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition did not settle in time')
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
  readonly closeTracker: CloseTracker
  emit(name: string, ...args: unknown[]): Promise<unknown>
  preExecute(
    agent: TestAgent,
    callId: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ readonly result: unknown; readonly nextCalled: boolean }>
  close(agent: TestAgent, turn: number): Promise<void>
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
  cleanups.push(() => {
    for (const cleanup of disposers.splice(0).reverse()) {
      try {
        cleanup()
      } catch {
        // Cleanup failures must not mask the test result.
      }
    }
  })
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    const registered = [...(listeners.get(name) ?? [])]
    if (name === 'tools/pre-execute' || name === 'tools/execute') {
      const payload = args[0]
      let next = args[1] as () => unknown
      for (const listener of [...registered].reverse()) {
        const following = next
        next = () => listener(payload, following)
      }
      return await next()
    }
    let result: unknown
    for (const listener of registered) result = await listener(...args)
    return result
  }
  const closeTracker: CloseTracker = createCloseTracker()
  return {
    ctx,
    agent,
    other,
    steers,
    closeTracker,
    emit,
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
      const payload = { agent, turn, signal: new AbortController().signal }
      await emitWithCloseRetry({
        name: 'agent/turn-stopping',
        args: [payload],
        dispatch: () => emit('agent/turn-stopping', payload),
        steers,
        tracker: closeTracker,
        transient: (outcome) => {
          const reason =
            typeof outcome === 'object' && outcome !== null && 'reason' in outcome
              ? String((outcome as { readonly reason?: unknown }).reason ?? '')
              : typeof outcome === 'string'
                ? outcome
                : ''
          return reason.includes('workflows state is being prepared')
        },
        isPending: (steer) => steer.text.includes('workflows state is being prepared'),
      })
    },
  }
}

function apply(host: TestHost, config: Record<string, unknown> = {}): void {
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
  applyHost(
    host.ctx as never,
    config,
    withCloseTracker(
      {
        executionQualification: {
          unattendedExecution: true,
          reasons: ['controlled owner-intake Host fixture'],
        },
      },
      host.closeTracker,
    ),
  )
}

function denialReason(result: unknown): string {
  if (typeof result !== 'object' || result === null) return ''
  return String((result as { readonly reason?: unknown }).reason ?? '')
}

describe('owner intake durability across disabled execution and cross-process locks', () => {
  it('keeps a saved owner event pending while continuous execution is disabled and applies it after re-enable', async () => {
    const workspace = await gitWorkspace()
    const eventId = 'session-1\u0000user:7'
    await seedRecords(
      workspace,
      [
        {
          eventId,
          scopeId: 'session-1',
          status: 'pending',
          attempts: 0,
          nextAttemptAt: 0,
        },
      ],
      { [eventId]: ownerInput(workspace, 'user:7') },
    )
    const disabled = createHost(workspace)
    apply(disabled, {})
    await waitUntil(async () => {
      const goal = await disabled.preExecute(disabled.agent, 'goal-disabled', 'update_goal', {
        action: 'complete',
      })
      if (goal.nextCalled) return false
      const reason = denialReason(goal.result)
      return reason.includes('still pending') && reason.includes(eventId)
    })
    // Wait for at least one settled retry without losing the durable record.
    let persistedWhileDisabled:
      | {
          readonly records: ReadonlyArray<{ readonly eventId: string; readonly attempts: number }>
          readonly payloads: Record<string, unknown>
        }
      | undefined
    await waitUntil(async () => {
      const raw = await readFile(ownerIntakeStateFile(workspace), 'utf8').catch(() => '')
      if (raw === '') return false
      const parsed = JSON.parse(raw) as {
        readonly records?: ReadonlyArray<{ readonly eventId?: string; readonly attempts?: number }>
        readonly payloads?: Record<string, unknown>
      }
      const record = parsed.records?.find((entry) => entry.eventId === eventId)
      if (record === undefined || (record.attempts ?? 0) < 1) return false
      persistedWhileDisabled = {
        records: parsed.records as ReadonlyArray<{
          readonly eventId: string
          readonly attempts: number
        }>,
        payloads: parsed.payloads ?? {},
      }
      return true
    })
    const raw = await readFile(ownerIntakeStateFile(workspace), 'utf8')
    const checked = JSON.parse(raw) as {
      readonly records: ReadonlyArray<{ readonly eventId: string }>
      readonly payloads: Record<string, unknown>
    }
    expect(checked.records.some((record) => record.eventId === eventId)).toBe(true)
    expect(checked.payloads[eventId]).toBeDefined()
    expect(persistedWhileDisabled).toBeDefined()
    // Dispose the disabled host promptly so the retry backoff stays short for reload.
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
    await new Promise((resolve) => setTimeout(resolve, 150))
    const persisted = JSON.parse(await readFile(ownerIntakeStateFile(workspace), 'utf8')) as {
      readonly records: ReadonlyArray<{ readonly eventId: string }>
      readonly payloads: Record<string, unknown>
    }
    expect(persisted.records.some((record) => record.eventId === eventId)).toBe(true)
    expect(persisted.payloads[eventId]).toBeDefined()

    const enabled = createHost(workspace)
    apply(enabled, {
      continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
    })
    await waitUntil(async () => {
      const goal = await enabled.preExecute(enabled.agent, 'goal-enabled', 'update_goal', {
        action: 'complete',
      })
      return goal.nextCalled && denialReason(goal.result) === ''
    })
    await waitUntil(async () => {
      const raw = await readFile(ownerIntakeStateFile(workspace), 'utf8').catch(() => '')
      if (raw === '') return false
      try {
        const state = JSON.parse(raw) as {
          readonly records: readonly unknown[]
          readonly payloads: Record<string, unknown>
        }
        return state.records.length === 0 && Object.keys(state.payloads).length === 0
      } catch {
        return false
      }
    })
  })

  it('reflects persisted pending and unresolved records while another live host owns the queue', {
    timeout: 20_000,
  }, async () => {
    const workspace = await gitWorkspace()
    await seedRecords(workspace, [
      {
        eventId: 'evt-pending',
        scopeId: 'session-1',
        status: 'pending',
        attempts: 0,
        nextAttemptAt: Date.now() + 600_000,
      },
      {
        eventId: 'evt-unresolved',
        scopeId: 'session-3',
        status: 'unresolved',
        attempts: 1,
        nextAttemptAt: 0,
        lastError: 'invalid owner evidence',
      },
    ])
    const liveOwner = storageFor(workspace)
    await liveOwner.load()
    cleanups.push(() => liveOwner.release())

    const host = createHost(workspace)
    apply(host)
    await new Promise((resolve) => setTimeout(resolve, 500))
    await waitUntil(async () => {
      const other = await host.preExecute(host.other, 'goal-other', 'update_goal', {
        action: 'complete',
      })
      return other.nextCalled
    }, 10_000)
    await waitUntil(async () => {
      const goal = await host.preExecute(host.agent, 'goal-pending', 'update_goal', {
        action: 'complete',
      })
      const reason = denialReason(goal.result)
      return !goal.nextCalled && reason.includes('still pending') && reason.includes('evt-pending')
    }, 3_000)
    for (let close = 0; close < 6; close += 1) await host.close(host.agent, 1)
    const closeTexts = host.steers
      .filter((entry) => entry.agentId === 'session-1')
      .map((entry) => entry.text)
    const closeRefusals = closeTexts.filter((text) => text.includes('still pending'))
    expect(closeRefusals.length).toBeGreaterThan(0)
    expect(closeRefusals.length).toBeLessThanOrEqual(3)
    // The protected gate remains fail-closed after the close steering bound.
    await waitUntil(async () => {
      const stillBlocked = await host.preExecute(host.agent, 'goal-after-bound', 'update_goal', {
        action: 'complete',
      })
      return !stillBlocked.nextCalled && denialReason(stillBlocked.result).includes('still pending')
    })
  })

  it('allows a clean second host to proceed when the live owner queue has no blocking records', async () => {
    const workspace = await gitWorkspace()
    await seedRecords(workspace, [])
    const liveOwner = storageFor(workspace)
    await liveOwner.load()
    cleanups.push(() => liveOwner.release())
    const host = createHost(workspace)
    apply(host)
    await new Promise((resolve) => setTimeout(resolve, 500))
    await waitUntil(async () => {
      const goal = await host.preExecute(host.agent, 'goal-clean', 'update_goal', {
        action: 'complete',
      })
      return goal.nextCalled
    })
    await host.close(host.agent, 1)
    const closeTexts = host.steers
      .filter((entry) => entry.agentId === 'session-1')
      .map((entry) => entry.text)
      .join('\n')
    expect(closeTexts).not.toContain('owner-intake state is not ready')
    expect(closeTexts).not.toContain('still pending')
  })

  it('never allows a local pending observation while the read-only owner snapshot is empty or stale', async () => {
    const workspace = await gitWorkspace()
    await seedRecords(workspace, [])
    const liveOwner = storageFor(workspace)
    await liveOwner.load()
    cleanups.push(() => liveOwner.release())
    const host = createHost(workspace)
    apply(host, {
      continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
    })
    await new Promise((resolve) => setTimeout(resolve, 500))
    await waitUntil(async () => {
      const goal = await host.preExecute(host.agent, 'goal-empty', 'update_goal', {
        action: 'complete',
      })
      return goal.nextCalled
    }, 10_000)
    ;(host.agent.session as { snapshotEvents?: () => unknown }).snapshotEvents = () => [
      { type: 'turn/start', data: { turn: 1 } },
      {
        type: 'user/message',
        seq: 9,
        data: { source: { kind: 'user' }, turn: 1, text: 'Finish the authorized change.' },
      },
    ]
    await host.emit(
      'agent/pre-step',
      {
        agent: host.agent,
        turn: 1,
        step: 1,
        messages: [],
        signal: new AbortController().signal,
        modelSelection: { provider: 'p', model: 'm' },
      },
      async () => ({ kind: 'continue' }),
    )
    const eventId = 'session-1\u0000user:9'
    await waitUntil(async () => {
      const goal = await host.preExecute(host.agent, 'goal-local-pending', 'update_goal', {
        action: 'complete',
      })
      if (goal.nextCalled) return false
      const reason = denialReason(goal.result)
      return reason.includes('still pending') && reason.includes(eventId)
    }, 5_000)
    // Even after the cached read-only view becomes stale, local pending still blocks.
    await new Promise((resolve) => setTimeout(resolve, 1_200))
    await waitUntil(async () => {
      const goal = await host.preExecute(host.agent, 'goal-stale-pending', 'update_goal', {
        action: 'complete',
      })
      return !goal.nextCalled && denialReason(goal.result).includes('still pending')
    }, 5_000)
  })

  it('keeps verify obligations after the owner-intake close steering budget is exhausted', async () => {
    const workspace = await gitWorkspace()
    await seedRecords(workspace, [
      {
        eventId: 'evt-close-budget',
        scopeId: 'session-1',
        status: 'pending',
        attempts: 0,
        nextAttemptAt: Date.now() + 600_000,
      },
    ])
    const host = createHost(workspace)
    apply(host, { verify: { commands: ['pnpm check'] } })
    await new Promise((resolve) => setTimeout(resolve, 500))
    await host.emit(
      'agent/pre-step',
      {
        agent: host.agent,
        turn: 1,
        step: 1,
        messages: [],
        signal: new AbortController().signal,
        modelSelection: { provider: 'p', model: 'm' },
      },
      async () => ({ kind: 'continue' }),
    )
    await host.emit(
      'tools/result',
      {
        agent: host.agent,
        callId: 'write-1',
        name: 'write',
        arguments: { file_path: 'src/app.ts' },
      },
      { isError: false, content: [{ type: 'text', text: 'ok' }] },
    )
    for (let close = 0; close < 6; close += 1) await host.close(host.agent, 1)
    const texts = host.steers
      .filter((entry) => entry.agentId === 'session-1')
      .map((entry) => entry.text)
    const ownerRefusals = texts.filter(
      (text) => text.includes('still pending') && text.includes('evt-close-budget'),
    )
    expect(ownerRefusals.length).toBeGreaterThan(0)
    expect(ownerRefusals.length).toBeLessThanOrEqual(3)
    expect(texts.join('\n')).toContain('Run the configured verification command')
  })

  it('probes the authoritative signed queue before allowing a protected decision', async () => {
    const workspace = await gitWorkspace()
    await seedRecords(workspace, [])
    const liveOwner = storageFor(workspace)
    await liveOwner.load()
    cleanups.push(() => liveOwner.release())
    const host = createHost(workspace)
    apply(host)
    await new Promise((resolve) => setTimeout(resolve, 500))
    await waitUntil(async () => {
      const goal = await host.preExecute(host.agent, 'goal-before-save', 'update_goal', {
        action: 'complete',
      })
      return goal.nextCalled
    }, 10_000)
    // The cached read-only snapshot is empty; the live owner now saves a pending event.
    const eventId = 'evt-late-pending'
    liveOwner.remember(eventId, ownerInput(workspace, 'user:late'))
    await liveOwner.save([
      {
        eventId,
        scopeId: 'session-1',
        status: 'pending',
        attempts: 0,
        nextAttemptAt: Date.now() + 600_000,
      },
    ])
    // Within the 1s snapshot TTL the protected gate must not allow from the stale empty cache.
    const immediate = await host.preExecute(host.agent, 'goal-after-save', 'update_goal', {
      action: 'complete',
    })
    expect(immediate.nextCalled).toBe(false)
    await waitUntil(async () => {
      const goal = await host.preExecute(host.agent, 'goal-after-save-retry', 'update_goal', {
        action: 'complete',
      })
      const reason = denialReason(goal.result)
      return !goal.nextCalled && reason.includes('still pending') && reason.includes(eventId)
    }, 5_000)
  })

  it('combines the signed incoming journal with the read-only state and fails closed on pending or corrupt incoming data', async () => {
    const workspace = await gitWorkspace()
    await seedRecords(workspace, [])
    const liveOwner = storageFor(workspace)
    await liveOwner.load()
    cleanups.push(() => liveOwner.release())
    await liveOwner.enqueueIncoming(
      { eventId: 'evt-incoming-pending', scopeId: 'session-1' },
      ownerInput(workspace, 'evt-incoming-pending'),
    )
    const host = createHost(workspace)
    apply(host)
    await waitUntil(async () => {
      const goal = await host.preExecute(host.agent, 'goal-incoming-pending', 'update_goal', {
        action: 'complete',
      })
      const reason = denialReason(goal.result)
      return (
        !goal.nextCalled &&
        reason.includes('still pending') &&
        reason.includes('evt-incoming-pending')
      )
    }, 5_000)

    await writeFile(ownerIntakeIncomingFile(workspace), '{"v":1,"broken":true}', 'utf8')
    const corruptHost = createHost(workspace)
    apply(corruptHost)
    await waitUntil(async () => {
      const goal = await corruptHost.preExecute(
        corruptHost.agent,
        'goal-incoming-corrupt',
        'update_goal',
        { action: 'complete' },
      )
      const reason = denialReason(goal.result)
      return !goal.nextCalled && reason.includes('not ready or is unreadable')
    }, 5_000)
  })

  it('clears stale local pending only after signed processedOwnerEvents confirmation', async () => {
    const workspace = await gitWorkspace()
    const firstShortId = 'user:101'
    const secondShortId = 'user:102'
    const firstEventId = `session-1\u0000${firstShortId}`
    const secondEventId = `session-1\u0000${secondShortId}`
    await seedRecords(
      workspace,
      [
        {
          eventId: firstEventId,
          scopeId: 'session-1',
          status: 'pending',
          attempts: 0,
          nextAttemptAt: Date.now() + 600_000,
        },
        {
          eventId: secondEventId,
          scopeId: 'session-1',
          status: 'pending',
          attempts: 0,
          nextAttemptAt: Date.now() + 600_000,
        },
      ],
      {
        [firstEventId]: ownerInput(workspace, firstShortId),
        [secondEventId]: ownerInput(workspace, secondShortId),
      },
    )
    const originalLoad = OwnerIntakeFileStorage.prototype.load
    let captured: OwnerIntakeFileStorage | undefined
    const loadSpy = vi.spyOn(OwnerIntakeFileStorage.prototype, 'load').mockImplementation(function (
      this: OwnerIntakeFileStorage,
    ) {
      captured ??= this
      return originalLoad.call(this)
    })
    cleanups.push(() => loadSpy.mockRestore())
    const host = createHost(workspace)
    apply(host, {
      continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
    })
    await waitUntil(async () => {
      const goal = await host.preExecute(host.agent, 'goal-local-before', 'update_goal', {
        action: 'complete',
      })
      const reason = denialReason(goal.result)
      return (
        !goal.nextCalled &&
        reason.includes('still pending') &&
        reason.includes(firstEventId) &&
        reason.includes(secondEventId)
      )
    }, 5_000)
    expect(captured).toBeDefined()
    const ownerDir = `${ownerIntakeStateFile(workspace)}.owner`
    const entries = await readdir(ownerDir)
    const ownMarker = entries.find((name) => name.startsWith('owner.'))
    expect(ownMarker).toBeDefined()
    await writeFile(
      join(ownerDir, 'owner.foreign-token.json'),
      JSON.stringify({ token: 'foreign-token', pid: process.pid, at: Date.now() }),
      'utf8',
    )
    if (ownMarker !== undefined) await unlink(join(ownerDir, ownMarker))
    await captured?.load().catch(() => undefined)
    await rm(ownerDir, { recursive: true, force: true })
    await seedRecords(workspace, [])
    let allowedEarly = false
    await waitUntil(async () => {
      const stillBlocked = await host.preExecute(
        host.agent,
        'goal-local-after-empty',
        'update_goal',
        { action: 'complete' },
      )
      if (stillBlocked.nextCalled) {
        allowedEarly = true
        return true
      }
      const stillReason = denialReason(stillBlocked.result)
      return (
        stillReason.includes('still pending') &&
        stillReason.includes(firstEventId) &&
        stillReason.includes(secondEventId)
      )
    }, 5_000)
    expect(allowedEarly).toBe(false)
    const execution = (host.ctx.get as (name: string) => unknown)('workflowsExecution') as {
      recordOwnerEvent(input: Record<string, unknown>): Promise<unknown>
      snapshotState(workspace: string): Promise<Record<string, unknown>>
    }
    const processed = await execution.recordOwnerEvent({
      ...ownerInput(workspace, firstShortId),
      scope: { kind: 'changes', changes: ['auth'] },
    })
    expect(processed).toMatchObject({ status: 'authorized' })
    const state = await execution.snapshotState(workspace)
    expect(Object.keys(state.processedOwnerEvents as Record<string, unknown>)).toContain(
      firstEventId,
    )
    let remainsPendingReason = ''
    const firstConfirmationDeadline = Date.now() + 5_000
    let firstCleared = false
    while (Date.now() < firstConfirmationDeadline) {
      const goal = await host.preExecute(host.agent, 'goal-local-after-first', 'update_goal', {
        action: 'complete',
      })
      if (goal.nextCalled) break
      remainsPendingReason = denialReason(goal.result)
      if (
        remainsPendingReason.includes('still pending') &&
        remainsPendingReason.includes(secondEventId) &&
        !remainsPendingReason.includes(firstEventId)
      ) {
        firstCleared = true
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    expect(firstCleared, remainsPendingReason).toBe(true)
    const secondProcessed = await execution.recordOwnerEvent({
      ...ownerInput(workspace, secondShortId),
      scope: { kind: 'changes', changes: ['auth'] },
    })
    expect(secondProcessed).toMatchObject({ status: 'authorized' })
    let lastProcessedReason = ''
    const processedDeadline = Date.now() + 5_000
    let clearedAfterProcessing = false
    while (Date.now() < processedDeadline) {
      const goal = await host.preExecute(host.agent, 'goal-local-after-processed', 'update_goal', {
        action: 'complete',
      })
      lastProcessedReason = denialReason(goal.result)
      if (
        !lastProcessedReason.includes('still pending') &&
        !lastProcessedReason.includes(firstEventId) &&
        !lastProcessedReason.includes(secondEventId) &&
        lastProcessedReason.includes('managed completion refused')
      ) {
        clearedAfterProcessing = true
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    expect(clearedAfterProcessing, lastProcessedReason).toBe(true)
  })

  it('keeps the local overflow prohibition even when the remote read-only snapshot is clean', async () => {
    const workspace = await gitWorkspace()
    await seedRecords(workspace, [])
    const liveOwner = storageFor(workspace)
    await liveOwner.load()
    cleanups.push(() => liveOwner.release())
    const host = createHost(workspace)
    apply(host, {
      continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
    })
    await new Promise((resolve) => setTimeout(resolve, 500))
    await waitUntil(async () => {
      const goal = await host.preExecute(host.agent, 'goal-clean-before-overflow', 'update_goal', {
        action: 'complete',
      })
      return goal.nextCalled
    }, 10_000)
    const preStep = async (
      agent: TestAgent,
      events: readonly unknown[],
      callId: string,
    ): Promise<void> => {
      ;(agent.session as { snapshotEvents?: () => unknown }).snapshotEvents = () => events
      await host.emit(
        'agent/pre-step',
        {
          agent,
          turn: 1,
          step: 1,
          messages: [],
          signal: new AbortController().signal,
          modelSelection: { provider: 'p', model: 'm' },
          callId,
        },
        async () => ({ kind: 'continue' }),
      )
    }
    const events: unknown[] = [{ type: 'turn/start', data: { turn: 1 } }]
    for (let seq = 1; seq <= 1024; seq += 1) {
      events.push({
        type: 'user/message',
        seq,
        data: { source: { kind: 'user' }, turn: 1, text: 'Please inspect the workspace.' },
      })
    }
    await preStep(host.other, events, 'fill-queue')
    await preStep(
      host.agent,
      [
        { type: 'turn/start', data: { turn: 1 } },
        {
          type: 'user/message',
          seq: 1,
          data: { source: { kind: 'user' }, turn: 1, text: 'Overflow event.' },
        },
      ],
      'overflow-event',
    )
    await new Promise((resolve) => setTimeout(resolve, 100))
    const immediate = await host.preExecute(host.agent, 'goal-overflow-immediate', 'update_goal', {
      action: 'complete',
    })
    expect(immediate.nextCalled).toBe(false)
    // Session-1 has no local record (overflowed) and the remote snapshot is clean.
    await waitUntil(async () => {
      const goal = await host.preExecute(host.agent, 'goal-after-overflow', 'update_goal', {
        action: 'complete',
      })
      if (goal.nextCalled) return false
      const reason = denialReason(goal.result)
      return reason.includes('owner-intake state is not ready')
    }, 5_000)
  })

  it('publishes the overflow prohibition synchronously before the submit promise resumes', async () => {
    const projections = new ProjectionStore()
    const intake = new ObservedOwnerIntakeRetry({
      workspaceId: 'ws-overflow-race',
      projections,
      apply: async () => ({ status: 'applied' }),
      timers: { setTimeout: () => 0, clearTimeout: () => {} },
    })
    try {
      for (let index = 0; index < 1024; index += 1) {
        await intake.submit({ eventId: `other-${String(index)}`, scopeId: 'other-scope' })
      }
      const overflow = intake.submit({ eventId: 'overflow-event', scopeId: 'session-1' })
      // Runs after the base overflow branch but before the async override resumes.
      const between = Promise.resolve().then(() => ({
        overflowed: intake.overflowed,
        blocked: intake.hasGlobalLocalBlock,
        decision: intake.checkProtected('session-1'),
      }))
      const [result, observed] = await Promise.all([overflow, between])
      expect(result).toMatchObject({ ok: false, reason: 'retry_queue_full' })
      expect(observed.overflowed).toBe(true)
      expect(observed.blocked).toBe(true)
      expect(observed.decision.allowed).toBe(false)
    } finally {
      await intake.dispose()
    }
  })

  it('bounds keyless close steering and retries the host key load', async () => {
    const workspace = await gitWorkspace()
    process.env.DSH_WORKFLOWS_HOST_KEY = 'not-a-valid-host-key'
    const host = createHost(workspace)
    applyHost(host.ctx as never, {}, withCloseTracker({}, host.closeTracker))
    await new Promise((resolve) => setTimeout(resolve, 500))
    for (let close = 0; close < 6; close += 1) await host.close(host.agent, 1)
    const closeTexts = host.steers
      .filter((entry) => entry.agentId === 'session-1')
      .map((entry) => entry.text)
      .filter((text) => text.startsWith('the close is refused:'))
    expect(closeTexts.length).toBeGreaterThan(0)
    expect(closeTexts.length).toBeLessThanOrEqual(3)
    const archive = await host.preExecute(host.agent, 'archive-keyless', 'pwsh', {
      command: 'openspec archive auth',
    })
    expect(archive.nextCalled).toBe(false)

    const gate = (host.ctx.get as (name: string) => unknown)('workflowsArchiveGate') as {
      authorizeAndCheck(
        workspace: string,
        change: string,
      ): Promise<{ readonly ok: boolean; readonly reason?: string }>
    }
    const failed = await gate.authorizeAndCheck(workspace, 'auth')
    expect(failed.ok).toBe(false)
    expect(failed.reason ?? '').toContain('host key is unavailable')
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const retried = await gate.authorizeAndCheck(workspace, 'auth')
    expect(retried.reason ?? '').not.toContain('host key is unavailable')
  })
})
