import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../../src/host/index.ts'
import { bootstrapPrompt, taskTitleFor } from '../../src/host/prompts.ts'
import { canonicalRepositoryId } from '../../src/host/repositories.ts'
import {
  createDependenciesHost,
  type DependenciesRuntime,
  type HostOptions,
} from '../../src/host/runtime.ts'
import { buildTiming, scheduleRevision } from '../../src/host/schedule-rule.ts'
import * as stateModule from '../../src/host/state.ts'
import { readBindings, readIntents, readJournal } from '../../src/host/state.ts'
import {
  cleanupTemp,
  configureCluster,
  createFakeContext,
  type FakeHost,
  FakePlacement,
  FakeSchedule,
  fakeGit,
  loaderEntry,
  registryOf,
  type TestWorkspace,
  tempDir,
} from './fakes.ts'

const winPath = (drive: string, tail: string): string => drive + ':' + tail

afterEach(() => {
  vi.useRealTimers()
  cleanupTemp()
})

const REPO_A = canonicalRepositoryId('github.com/org/repoa')
const START = Date.parse('2026-12-28T08:00:00.000Z')
const ANCHOR = '2026-12-28T09:00:00.000Z'
const KEY = `${REPO_A}|${ANCHOR}`
const IN_WINDOW = Date.parse('2026-12-28T09:05:00.000Z')

const repos: readonly TestWorkspace[] = [
  { id: 'ws-a', title: 'Repo A', path: winPath('C', '\\work\\repo-a') },
]
const git = () =>
  fakeGit({
    [winPath('C', '\\work\\repo-a')]: { git: true, remote: 'https://github.com/Org/RepoA.git' },
  })

interface World {
  readonly root: string
  readonly stateDir: string
  readonly remoteDir: string
  readonly schedule: FakeSchedule
  readonly placement: FakePlacement | undefined
  readonly fake: FakeHost
  readonly config: Record<string, unknown>
  readonly options: HostOptions
  readonly logs: string[]
  now: number
  host: DependenciesRuntime
}

function makeWorld(
  input: {
    readonly configured?: 'cluster'
    readonly repos?: readonly TestWorkspace[]
    readonly git?: HostOptions['git']
    readonly config?: Record<string, unknown>
    readonly options?: Partial<HostOptions>
    readonly now?: number
  } = {},
): World {
  const root = tempDir()
  const stateDir = join(root, 'dependencies')
  const remoteDir = join(root, 'remote-agents')
  if (input.configured === 'cluster') configureCluster(remoteDir)
  const schedule = new FakeSchedule()
  const placement = new FakePlacement(schedule)
  const fake = createFakeContext({
    schedule,
    placement,
    workspaceRegistry: registryOf(input.repos ?? repos),
  })
  const config: Record<string, unknown> = {
    remoteAgentsStateDir: remoteDir,
    ...(input.config ?? {}),
  }
  const logs: string[] = []
  const world = {
    root,
    stateDir,
    remoteDir,
    schedule,
    placement,
    fake,
    config,
    logs,
    now: input.now ?? START,
  } as World
  const options: HostOptions = {
    stateDir,
    now: () => world.now,
    timeZone: 'UTC',
    git: input.git ?? git(),
    log: (message: string) => logs.push(message),
    ...(input.options ?? {}),
  }
  ;(world as { options: HostOptions }).options = options
  ;(world as { host: DependenciesRuntime }).host = createDependenciesHost(
    fake.ctx,
    world.config,
    options,
  )
  return world
}

interface AppliedWorld {
  readonly root: string
  readonly stateDir: string
  readonly remoteDir: string
  readonly schedule: FakeSchedule
  readonly placement: FakePlacement
  readonly fake: FakeHost
  readonly logs: string[]
  now: number
}

function applyWorld(input: {
  readonly entry: ReturnType<typeof loaderEntry>
  readonly configured?: 'cluster'
  readonly repos?: readonly TestWorkspace[]
  readonly git?: HostOptions['git']
  readonly options?: Partial<HostOptions>
  readonly now?: number
  readonly throwingTimerGetter?: boolean
}): AppliedWorld {
  const root = tempDir()
  const stateDir = join(root, 'dependencies')
  const remoteDir = join(root, 'remote-agents')
  if (input.configured === 'cluster') configureCluster(remoteDir)
  const schedule = new FakeSchedule()
  const placement = new FakePlacement(schedule)
  const fake = createFakeContext({
    schedule,
    placement,
    workspaceRegistry: registryOf(input.repos ?? repos),
    entry: input.entry,
  })
  if (input.throwingTimerGetter === true) {
    Object.defineProperty(fake.ctx, 'setInterval', {
      configurable: true,
      get() {
        throw new Error('cannot get property "std:timer" without inject')
      },
    })
  }
  const logs: string[] = []
  const world: AppliedWorld = {
    root,
    stateDir,
    remoteDir,
    schedule,
    placement,
    fake,
    logs,
    now: input.now ?? START,
  }
  apply(
    fake.ctx as never,
    { remoteAgentsStateDir: remoteDir },
    {
      stateDir,
      now: () => world.now,
      timeZone: 'UTC',
      git: input.git ?? git(),
      log: (message: string) => logs.push(message),
      reconcileIntervalMs: 250,
      ...(input.options ?? {}),
    },
  )
  return world
}

function occurrences(world: World) {
  return readJournal(world.stateDir).occurrences
}

async function admitStarted(world: World, sessionId = 'sess-1'): Promise<string> {
  await world.host.start()
  const binding = readBindings(world.stateDir)[0]
  if (binding === undefined) throw new Error('missing binding')
  world.schedule.deliver(binding.taskId, {
    scheduledAt: ANCHOR,
    targetSessionId: sessionId,
    messageId: 'msg-1',
  })
  world.now = IN_WINDOW
  const admitted = (await world.host.admit(sessionId)) as Record<string, unknown>
  expect(admitted.admitted).toBe(true)
  return binding.taskId
}

function intentFor(anchorAt = ANCHOR) {
  return {
    repoId: REPO_A,
    title: 'Repo A',
    taskTitle: taskTitleFor('Repo A'),
    workspaceId: 'ws-a',
    frequency: 'weekly' as const,
    timeZone: 'UTC',
    anchorAt,
    scheduleRevision: scheduleRevision('weekly', 'UTC', anchorAt),
    promptHash: 'intent-prompt-hash',
    createdAt: '2026-12-28T07:00:00.000Z',
  }
}

describe('Lane 2 round 2 review fixes', () => {
  it('keeps started across same-process HMR while the session is live and allows finish', async () => {
    const sessions = new Map<string, unknown>([['sess-1', { id: 'sess-1' }]])
    const world = makeWorld()
    world.fake.setService('agents', {
      get: (sessionId: string) => sessions.get(sessionId),
    })
    await admitStarted(world)
    const processId = occurrences(world)[KEY]?.processId
    expect(typeof processId).toBe('string')

    world.now = IN_WINDOW + 60_000
    const replacement = createDependenciesHost(world.fake.ctx, world.config, world.options)
    expect(replacement.processId).toBe(world.host.processId)
    await replacement.start()
    expect(occurrences(world)[KEY]).toMatchObject({
      state: 'started',
      sessionId: 'sess-1',
      processId,
    })

    const finished = (await replacement.finish('sess-1', {
      outcome: 'completed',
      summary: 'after hmr',
    })) as Record<string, unknown>
    expect(finished.recorded).toBe(true)
    expect(occurrences(world)[KEY]).toMatchObject({
      state: 'completed',
      summary: 'after hmr',
    })
  })

  it('keeps started across same-process replacement when no session service is available', async () => {
    const world = makeWorld()
    await admitStarted(world)
    world.now = IN_WINDOW + 60_000
    const replacement = createDependenciesHost(world.fake.ctx, world.config, world.options)
    await replacement.start()
    expect(occurrences(world)[KEY]).toMatchObject({ state: 'started' })
    expect(((await replacement.admit('sess-1')) as Record<string, unknown>).admitted).toBe(false)
  })

  it('marks a dead same-process session as interrupted through production agents lookup', async () => {
    const sessions = new Map<string, unknown>([['sess-1', { id: 'sess-1' }]])
    const world = makeWorld()
    world.fake.setService('sessions', {
      get: (sessionId: string) => sessions.get(sessionId),
    })
    await admitStarted(world)
    sessions.delete('sess-1')
    world.now = IN_WINDOW + 60_000
    const replacement = createDependenciesHost(world.fake.ctx, world.config, world.options)
    await replacement.start()
    expect(occurrences(world)[KEY]).toMatchObject({
      state: 'unknown',
      reason: 'interrupted',
    })
    const replay = (await replacement.admit('sess-1')) as Record<string, unknown>
    expect(replay.admitted).toBe(false)
    expect(replay.reason).toBe('already-recorded')
    expect(readJournal(world.stateDir).escalations).toEqual({})
  })

  it('marks started from a different Host process as interrupted even when the session is live', async () => {
    const sessions = new Map<string, unknown>([['sess-1', { id: 'sess-1' }]])
    const world = makeWorld()
    world.fake.setService('agents', {
      get: (sessionId: string) => sessions.get(sessionId),
    })
    await admitStarted(world)
    world.now = IN_WINDOW + 60_000
    const restarted = createDependenciesHost(world.fake.ctx, world.config, {
      ...world.options,
      hostProcessId: 'different-host-process',
    })
    await restarted.start()
    expect(occurrences(world)[KEY]).toMatchObject({
      state: 'unknown',
      reason: 'interrupted',
    })
    const replay = (await restarted.admit('sess-1')) as Record<string, unknown>
    expect(replay.admitted).toBe(false)
    expect(replay.reason).toBe('already-recorded')
    expect(readJournal(world.stateDir).escalations).toEqual({})
  })

  it('adopts and pauses an intent-only task when placement becomes blocked', async () => {
    let failBindings = true
    const world = makeWorld({
      configured: 'cluster',
      options: {
        writeBindings: (stateDir, bindings) => {
          if (failBindings) throw new Error('injected binding write failure')
          stateModule.writeBindings(stateDir, bindings)
        },
      },
    })
    await world.host.start()
    const task = world.schedule.tasks[0]
    if (task === undefined) throw new Error('missing task')
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toHaveLength(1)
    failBindings = false
    world.fake.setService('automationPlacement', undefined)
    await world.host.reconcile()
    expect(world.schedule.task(task.id)?.status).toBe('paused')
    const bindings = readBindings(world.stateDir)
    expect(bindings).toHaveLength(1)
    expect(bindings[0]).toMatchObject({
      taskId: task.id,
      repoId: REPO_A,
      pausedByPlugin: true,
    })
    expect(readIntents(world.stateDir)).toEqual([])
    expect(world.placement?.isLeaderOnly(task.id)).toBe(true)
  })

  it('does not duplicate an intent-only task when Git becomes unavailable before recovery', async () => {
    let failBindings = true
    let gitAvailable = true
    const baseGit = git()
    const world = makeWorld({
      configured: 'cluster',
      git: async (cwd, args) => {
        if (!gitAvailable) throw new Error('git unavailable')
        return baseGit(cwd, args)
      },
      options: {
        writeBindings: (stateDir, bindings) => {
          if (failBindings) throw new Error('injected binding write failure')
          stateModule.writeBindings(stateDir, bindings)
        },
      },
    })
    await world.host.start()
    expect(world.schedule.tasks).toHaveLength(1)
    const taskId = world.schedule.tasks[0]?.id
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toHaveLength(1)

    gitAvailable = false
    await world.host.reconcile()
    expect(world.schedule.tasks).toHaveLength(1)
    expect(world.schedule.creates).toHaveLength(1)
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toHaveLength(1)

    gitAvailable = true
    failBindings = false
    await world.host.reconcile()
    expect(world.schedule.tasks).toHaveLength(1)
    expect(world.schedule.tasks[0]?.id).toBe(taskId)
    expect(world.schedule.creates).toHaveLength(1)
    expect(readBindings(world.stateDir)).toHaveLength(1)
    expect(readIntents(world.stateDir)).toEqual([])
  })

  it('deletes an intent-only task on explicit deselection even when Git is unavailable', async () => {
    let failBindings = true
    let gitAvailable = true
    const baseGit = git()
    const world = makeWorld({
      configured: 'cluster',
      git: async (cwd, args) => {
        if (!gitAvailable) throw new Error('git unavailable')
        return baseGit(cwd, args)
      },
      options: {
        writeBindings: (stateDir, bindings) => {
          if (failBindings) throw new Error('injected binding write failure')
          stateModule.writeBindings(stateDir, bindings)
        },
      },
    })
    await world.host.start()
    const task = world.schedule.tasks[0]
    if (task === undefined) throw new Error('missing task')
    expect(world.placement?.isLeaderOnly(task.id)).toBe(true)
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toHaveLength(1)

    gitAvailable = false
    failBindings = false
    world.config.repositories = []
    await world.host.reconcile()
    expect(world.schedule.task(task.id)).toBeUndefined()
    expect(world.schedule.tasks).toHaveLength(0)
    expect(world.placement?.isLeaderOnly(task.id)).toBe(false)
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toEqual([])
  })

  it('pauses an intent-only task under blocked placement when Git is unavailable', async () => {
    const failBindings = true
    let gitAvailable = true
    const baseGit = git()
    const world = makeWorld({
      configured: 'cluster',
      git: async (cwd, args) => {
        if (!gitAvailable) throw new Error('git unavailable')
        return baseGit(cwd, args)
      },
      options: {
        writeBindings: (stateDir, bindings) => {
          if (failBindings) throw new Error('injected binding write failure')
          stateModule.writeBindings(stateDir, bindings)
        },
      },
    })
    await world.host.start()
    const task = world.schedule.tasks[0]
    if (task === undefined) throw new Error('missing task')
    expect(world.schedule.task(task.id)?.status).toBe('active')
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toHaveLength(1)

    gitAvailable = false
    world.fake.setService('automationPlacement', undefined)
    await world.host.reconcile()
    expect(world.schedule.task(task.id)?.status).toBe('paused')
    expect(
      world.schedule.edits.some((edit) => edit.action === 'update' && edit.patch.active === false),
    ).toBe(true)
    expect(world.schedule.tasks).toHaveLength(1)
    expect(world.schedule.creates).toHaveLength(1)
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toHaveLength(1)
    expect(failBindings).toBe(true)
  })

  it('removes an owned task when the repository identity changes under an explicit old selection', async () => {
    const world = makeWorld({
      configured: 'cluster',
      config: { repositories: [REPO_A] },
    })
    await world.host.start()
    expect(world.schedule.tasks).toHaveLength(1)
    const oldTaskId = world.schedule.tasks[0]?.id as string
    expect(world.placement?.isLeaderOnly(oldTaskId)).toBe(true)

    ;(world.options as { git?: HostOptions['git'] }).git = fakeGit({
      [winPath('C', '\\work\\repo-a')]: {
        git: true,
        remote: 'https://github.com/Org/RepoA2.git',
      },
    })
    await world.host.reconcile()
    expect(world.schedule.tasks).toHaveLength(0)
    expect(readBindings(world.stateDir)).toEqual([])
    expect(world.placement?.isLeaderOnly(oldTaskId)).toBe(false)

    const newId = canonicalRepositoryId('github.com/org/repoa2')
    world.config.repositories = [newId]
    await world.host.reconcile()
    expect(world.schedule.tasks).toHaveLength(1)
    expect(readBindings(world.stateDir)[0]?.repoId).toBe(newId)
  })

  it('keeps owned tasks and fails status when a Workspace directory cannot be resolved', async () => {
    const world = makeWorld({ configured: 'cluster' })
    await world.host.start()
    expect(world.schedule.tasks).toHaveLength(1)
    const taskId = world.schedule.tasks[0]?.id

    world.fake.setService('workspaceRegistry', {
      list: () => [{ id: 'ws-a', title: 'Repo A', defaultEnvironmentId: 'env-offline' }],
      environments: {
        mainDirectory: () => {
          throw new Error('environment lookup failed')
        },
      },
    })
    await world.host.reconcile()
    expect(world.schedule.tasks).toHaveLength(1)
    expect(world.schedule.tasks[0]?.id).toBe(taskId)
    expect(world.schedule.creates).toHaveLength(1)
    expect(readBindings(world.stateDir)).toHaveLength(1)
    await expect(world.host.status()).rejects.toThrow(/Workspace registry is unavailable/)
  })

  it('pauses an intent-only owned task under blocked placement while binding writes keep failing', async () => {
    let failBindings = true
    const world = makeWorld({
      configured: 'cluster',
      options: {
        writeBindings: (stateDir, bindings) => {
          if (failBindings) throw new Error('injected binding write failure')
          stateModule.writeBindings(stateDir, bindings)
        },
      },
    })
    await world.host.start()
    const task = world.schedule.tasks[0]
    if (task === undefined) throw new Error('missing task')
    expect(world.schedule.task(task.id)?.status).toBe('active')
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toHaveLength(1)

    world.fake.setService('automationPlacement', undefined)
    world.now = START + 60_000
    await expect(world.host.reconcile()).resolves.toBeUndefined()
    expect(world.schedule.task(task.id)?.status).toBe('paused')
    expect(
      world.schedule.edits.some((edit) => edit.action === 'update' && edit.patch.active === false),
    ).toBe(true)
    expect(world.schedule.tasks).toHaveLength(1)
    expect(world.schedule.creates).toHaveLength(1)
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toHaveLength(1)
    expect(world.placement?.isLeaderOnly(task.id)).toBe(true)

    failBindings = false
    await world.host.reconcile()
    const adopted = readBindings(world.stateDir)
    expect(adopted).toHaveLength(1)
    expect(adopted[0]).toMatchObject({
      taskId: task.id,
      repoId: REPO_A,
      pausedByPlugin: true,
    })
    expect(readIntents(world.stateDir)).toEqual([])
    expect(world.schedule.task(task.id)?.status).toBe('paused')
    expect(world.schedule.tasks).toHaveLength(1)
    expect(world.schedule.creates).toHaveLength(1)

    world.fake.setService('automationPlacement', world.placement)
    await world.host.reconcile()
    expect(world.schedule.task(task.id)?.status).toBe('active')
    expect(readBindings(world.stateDir)).toHaveLength(1)
    expect(readIntents(world.stateDir)).toEqual([])
    expect(world.schedule.creates).toHaveLength(1)
  })

  it('deletes an intent-only task on deselection while binding writes keep failing', async () => {
    const failBindings = true
    const world = makeWorld({
      configured: 'cluster',
      options: {
        writeBindings: (stateDir, bindings) => {
          if (failBindings) throw new Error('injected binding write failure')
          stateModule.writeBindings(stateDir, bindings)
        },
      },
    })
    await world.host.start()
    const task = world.schedule.tasks[0]
    if (task === undefined) throw new Error('missing task')
    expect(world.placement?.isLeaderOnly(task.id)).toBe(true)
    world.config.repositories = []
    world.now = START + 60_000
    await world.host.reconcile()
    expect(world.schedule.task(task.id)).toBeUndefined()
    expect(world.schedule.tasks.some((entry) => entry.status === 'active')).toBe(false)
    expect(world.placement?.clearCalls).toContain(task.id)
    expect(world.placement?.isLeaderOnly(task.id)).toBe(false)
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toEqual([])
    expect(failBindings).toBe(true)
  })

  it('deletes an intent-only task and clears its mark when the repository is deselected', async () => {
    const failBindings = true
    const world = makeWorld({
      configured: 'cluster',
      options: {
        writeBindings: (stateDir, bindings) => {
          if (failBindings) throw new Error('injected binding write failure')
          stateModule.writeBindings(stateDir, bindings)
        },
      },
    })
    await world.host.start()
    const task = world.schedule.tasks[0]
    if (task === undefined) throw new Error('missing task')
    expect(world.placement?.isLeaderOnly(task.id)).toBe(true)
    const userTask = await world.schedule.create({
      title: 'User task',
      prompt: 'Do user work',
      timing: buildTiming('weekly', 'UTC', ANCHOR),
      target: { kind: 'new_once' },
    })
    world.config.repositories = []
    await world.host.reconcile()
    expect(world.schedule.task(task.id)).toBeUndefined()
    expect(world.schedule.task(userTask.id)?.status).toBe('active')
    expect(world.placement?.clearCalls).toContain(task.id)
    expect(world.placement?.isLeaderOnly(task.id)).toBe(false)
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toEqual([])
  })

  it('deletes intent-only owned tasks on bundle removal while binding writes keep failing', async () => {
    const failBindings = true
    const world = applyWorld({
      configured: 'cluster',
      entry: loaderEntry({ registered: false }),
      options: {
        writeBindings: (stateDir, bindings) => {
          if (failBindings) throw new Error('injected binding write failure')
          stateModule.writeBindings(stateDir, bindings)
        },
      },
    })
    await world.fake.fetchStatus()
    const owned = world.schedule.tasks[0]
    if (owned === undefined) throw new Error('missing owned task')
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toHaveLength(1)
    const userTask = await world.schedule.create({
      title: 'User task',
      prompt: 'Do user work',
      timing: buildTiming('weekly', 'UTC', ANCHOR),
      target: { kind: 'new_once' },
    })

    await world.fake.dispose()

    expect(world.schedule.task(owned.id)).toBeUndefined()
    expect(world.schedule.tasks.map((task) => task.id)).toEqual([userTask.id])
    expect(world.schedule.task(userTask.id)?.status).toBe('active')
    expect(world.placement.clearCalls).toContain(owned.id)
    expect(world.placement.leaderOnly.size).toBe(0)
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toEqual([])
  })

  it('logs ambiguity and leaves multiple matching owned tasks and intent untouched', async () => {
    const world = makeWorld()
    stateModule.writeIntents(world.stateDir, [intentFor()])
    const first = await world.schedule.create({
      title: taskTitleFor('Repo A'),
      prompt: bootstrapPrompt(),
      timing: buildTiming('weekly', 'UTC', ANCHOR),
      target: { kind: 'new', create: { workspaceId: 'ws-a' } },
    })
    const second = await world.schedule.create({
      title: taskTitleFor('Repo A'),
      prompt: bootstrapPrompt(),
      timing: buildTiming('weekly', 'UTC', ANCHOR),
      target: { kind: 'new', create: { workspaceId: 'ws-a' } },
    })
    await world.host.start()
    expect(world.schedule.tasks.map((task) => task.id).sort()).toEqual([first.id, second.id].sort())
    expect(world.schedule.creates).toHaveLength(2)
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toHaveLength(1)
    expect(world.logs.some((message) => /multiple owned Schedule tasks/.test(message))).toBe(true)
  })

  it('pauses intent-only and marker-owned tasks on row disable with empty bindings', async () => {
    const failBindings = true
    const world = applyWorld({
      configured: 'cluster',
      entry: loaderEntry({ registered: true, disabled: true }),
      options: {
        writeBindings: (stateDir, bindings) => {
          if (failBindings) throw new Error('injected binding write failure')
          stateModule.writeBindings(stateDir, bindings)
        },
      },
    })
    await world.fake.fetchStatus()
    expect(world.schedule.tasks).toHaveLength(1)
    const owned = world.schedule.tasks[0]
    if (owned === undefined) throw new Error('missing owned task')
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toHaveLength(1)
    const userTask = await world.schedule.create({
      title: 'User task',
      prompt: 'Do user work',
      timing: buildTiming('weekly', 'UTC', ANCHOR),
      target: { kind: 'new_once' },
    })

    await world.fake.dispose()

    expect(world.schedule.task(owned.id)?.status).toBe('paused')
    expect(world.schedule.task(userTask.id)?.status).toBe('active')
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toHaveLength(1)
  })

  it('deletes intent-only and marker-owned tasks on bundle removal with empty bindings', async () => {
    let failBindings = true
    const world = applyWorld({
      configured: 'cluster',
      entry: loaderEntry({ registered: false }),
      options: {
        writeBindings: (stateDir, bindings) => {
          if (failBindings) throw new Error('injected binding write failure')
          stateModule.writeBindings(stateDir, bindings)
        },
      },
    })
    await world.fake.fetchStatus()
    const owned = world.schedule.tasks[0]
    if (owned === undefined) throw new Error('missing owned task')
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toHaveLength(1)
    failBindings = false
    const markerOnly = await world.schedule.create({
      title: 'Dependencies — Marker Only',
      prompt: bootstrapPrompt(),
      timing: buildTiming('weekly', 'UTC', ANCHOR),
      target: { kind: 'new_once' },
    })
    const userTask = await world.schedule.create({
      title: 'User task',
      prompt: 'Do user work',
      timing: buildTiming('weekly', 'UTC', ANCHOR),
      target: { kind: 'new_once' },
    })

    await world.fake.dispose()

    expect(world.schedule.task(owned.id)).toBeUndefined()
    expect(world.schedule.task(markerOnly.id)).toBeUndefined()
    expect(world.schedule.task(userTask.id)?.status).toBe('active')
    expect(world.schedule.tasks.map((task) => task.id)).toEqual([userTask.id])
    expect(world.placement.clearCalls).toContain(owned.id)
    expect(world.placement.clearCalls).toContain(markerOnly.id)
    expect(world.placement.leaderOnly.size).toBe(0)
    expect(readBindings(world.stateDir)).toEqual([])
    expect(readIntents(world.stateDir)).toEqual([])
  })

  it('falls back to the global timer when the Cordis std:timer getter throws, ticks, and clears on dispose', async () => {
    vi.useFakeTimers()
    const world = applyWorld({
      configured: 'cluster',
      entry: loaderEntry({ registered: true, disabled: false }),
      throwingTimerGetter: true,
    })
    await world.fake.fetchStatus()
    expect(world.schedule.tasks).toHaveLength(1)
    expect(vi.getTimerCount()).toBeGreaterThan(0)

    world.fake.setService('automationPlacement', undefined)
    world.now = START + 60_000
    await vi.advanceTimersByTimeAsync(250)
    await world.fake.fetchStatus()
    expect(world.schedule.tasks.every((task) => task.status === 'paused')).toBe(true)

    await world.fake.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })
})
