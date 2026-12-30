import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../../src/host/index.ts'
import { maintenancePrompt } from '../../src/host/prompts.ts'
import { canonicalRepositoryId } from '../../src/host/repositories.ts'
import {
  createDependenciesHost,
  type DependenciesRuntime,
  type HostOptions,
  type RuntimeEvidence,
} from '../../src/host/runtime.ts'
import { scheduleRevision } from '../../src/host/schedule-rule.ts'
import * as stateModule from '../../src/host/state.ts'
import { type Binding, emptyJournal, readBindings, readJournal } from '../../src/host/state.ts'
import { createStatusRoute } from '../../src/host/status-route.ts'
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

afterEach(cleanupTemp)

const REPO_A = canonicalRepositoryId('github.com/org/repoa')
const REPO_B = canonicalRepositoryId('github.com/org/repob')
const START = Date.parse('2026-12-28T08:00:00.000Z')
const BEFORE_WINDOW = Date.parse('2026-12-28T07:00:00.000Z')
const ANCHOR = '2026-12-28T09:00:00.000Z'
const KEY = `${REPO_A}|${ANCHOR}`
const IN_WINDOW = Date.parse('2026-12-28T09:05:00.000Z')
const PAST_DEADLINE = Date.parse('2026-12-28T09:30:00.000Z')

const repos: readonly TestWorkspace[] = [
  { id: 'ws-a', title: 'Repo A', path: winPath('C', '\\work\\repo-a') },
]
const twoRepos: readonly TestWorkspace[] = [
  { id: 'ws-a', title: 'Repo A', path: winPath('C', '\\work\\repo-a') },
  { id: 'ws-b', title: 'Repo B', path: winPath('C', '\\work\\repo-b') },
]
const git = () =>
  fakeGit({
    [winPath('C', '\\work\\repo-a')]: { git: true, remote: 'https://github.com/Org/RepoA.git' },
  })
const twoGit = () =>
  fakeGit({
    [winPath('C', '\\work\\repo-a')]: { git: true, remote: 'https://github.com/Org/RepoA.git' },
    [winPath('C', '\\work\\repo-b')]: { git: true, remote: 'https://github.com/Org/RepoB.git' },
  })

function bindingFor(input: {
  readonly repoId: string
  readonly taskId?: string
  readonly title?: string
  readonly frequency: Binding['frequency']
  readonly timeZone: string
  readonly anchorAt: string
}): Binding {
  return {
    repoId: input.repoId,
    taskId: input.taskId ?? 'task-x',
    title: input.title ?? 'Repo A',
    workspaceId: 'ws-a',
    frequency: input.frequency,
    timeZone: input.timeZone,
    anchorAt: input.anchorAt,
    scheduleRevision: scheduleRevision(input.frequency, input.timeZone, input.anchorAt),
    promptHash: 'prompt-hash',
    createdAt: '2026-12-20T00:00:00.000Z',
  }
}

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
    readonly root?: string
    readonly configured?: 'cluster'
    readonly withPlacement?: boolean
    readonly repos?: readonly TestWorkspace[]
    readonly git?: HostOptions['git']
    readonly config?: Record<string, unknown>
    readonly options?: Partial<HostOptions>
    readonly now?: number
    readonly stateDir?: string
    readonly sharedRemoteDir?: string
  } = {},
): World {
  const root = input.root ?? tempDir()
  const stateDir = input.stateDir ?? join(root, 'dependencies')
  const remoteDir = input.sharedRemoteDir ?? join(root, 'remote-agents')
  if (input.configured === 'cluster' && input.sharedRemoteDir === undefined) {
    configureCluster(remoteDir)
  }
  const schedule = new FakeSchedule()
  const placement = input.withPlacement === false ? undefined : new FakePlacement(schedule)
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

interface ApplyWorld extends World {
  readonly fake: FakeHost
}

function applyWorld(
  input: {
    readonly configured?: 'cluster'
    readonly withPlacement?: boolean
    readonly repos?: readonly TestWorkspace[]
    readonly git?: HostOptions['git']
    readonly config?: Record<string, unknown>
    readonly options?: Partial<HostOptions>
    readonly entry?: ReturnType<typeof loaderEntry>
    readonly now?: number
  } = {},
): ApplyWorld {
  const root = tempDir()
  const stateDir = join(root, 'dependencies')
  const remoteDir = join(root, 'remote-agents')
  if (input.configured === 'cluster') configureCluster(remoteDir)
  const schedule = new FakeSchedule()
  const placement = input.withPlacement === false ? undefined : new FakePlacement(schedule)
  const fake = createFakeContext({
    schedule,
    placement,
    workspaceRegistry: registryOf(input.repos ?? repos),
    ...(input.entry === undefined ? {} : { entry: input.entry }),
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
  } as ApplyWorld
  apply(fake.ctx as never, config, {
    stateDir,
    now: () => world.now,
    timeZone: 'UTC',
    git: input.git ?? git(),
    log: (message: string) => logs.push(message),
    reconcileIntervalMs: 250,
    ...(input.options ?? {}),
  })
  return world
}

function expectNoInstructions(result: Record<string, unknown>): void {
  expect(result.admitted).toBe(false)
  expect(result.instructions).toBeUndefined()
}

describe('Lane 2 review fixes', () => {
  it('writes suppression evidence before acknowledging observations and keeps failed writes replayable', async () => {
    let failJournal = false
    const world = makeWorld({
      configured: 'cluster',
      options: {
        writeJournal: (stateDir, journal) => {
          if (failJournal) throw new Error('injected journal write failure')
          stateModule.writeJournal(stateDir, journal)
        },
      },
    })
    await world.host.start()
    const binding = readBindings(world.stateDir)[0]
    const placement = world.placement
    if (binding === undefined || placement === undefined) throw new Error('missing setup')
    placement.observations = [
      {
        id: 'obs-1',
        taskId: binding.taskId,
        occurrenceAt: ANCHOR,
        cause: 'non-leader-active-leader',
        leadership: { activeLeader: true, quorum: true },
        recordedAt: '2026-12-28T09:00:01.000Z',
      },
    ]
    world.now = PAST_DEADLINE
    failJournal = true
    await expect(world.host.reconcile()).rejects.toThrow('injected journal write failure')
    expect(placement.acknowledgeCalls).toEqual([])
    expect(placement.observations.map((observation) => observation.id)).toEqual(['obs-1'])
    expect(readJournal(world.stateDir).occurrences[KEY]).toBeUndefined()

    failJournal = false
    await world.host.reconcile()
    expect(placement.acknowledgeCalls).toEqual([['obs-1']])
    expect(placement.observations).toEqual([])
    const journal = readJournal(world.stateDir)
    expect(journal.occurrences[KEY]).toMatchObject({
      state: 'unknown',
      cause: 'non-leader-active-leader',
      scope: 'local',
    })
    expect(Object.keys(journal.occurrences)).toEqual([KEY])
    expect(journal.escalations).toEqual({})

    placement.observations = [
      {
        id: 'obs-2',
        taskId: binding.taskId,
        occurrenceAt: ANCHOR,
        cause: 'non-leader-active-leader',
        leadership: { activeLeader: true, quorum: true },
        recordedAt: '2026-12-28T09:00:02.000Z',
      },
    ]
    await world.host.reconcile()
    expect(placement.acknowledgeCalls).toEqual([['obs-1'], ['obs-2']])
    expect(Object.keys(readJournal(world.stateDir).occurrences)).toEqual([KEY])
    expect(readJournal(world.stateDir).escalations).toEqual({})
  })

  it('promotes a local suppression unknown occurrence to started when leadership returns inside the window', async () => {
    const world = makeWorld({ configured: 'cluster' })
    await world.host.start()
    const binding = readBindings(world.stateDir)[0]
    const placement = world.placement
    if (binding === undefined || placement === undefined) throw new Error('missing setup')
    world.now = IN_WINDOW
    placement.snapshot = { activeLeader: false, quorum: false }
    placement.observations = [
      {
        id: 'obs-1',
        taskId: binding.taskId,
        occurrenceAt: ANCHOR,
        cause: 'no-quorum',
        leadership: { activeLeader: false, quorum: false },
        recordedAt: '2026-12-28T09:00:01.000Z',
      },
    ]
    await world.host.reconcile()
    expect(readJournal(world.stateDir).occurrences[KEY]).toMatchObject({
      state: 'unknown',
      cause: 'no-quorum',
      scope: 'local',
    })
    world.schedule.deliver(binding.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-1',
      messageId: 'msg-1',
    })

    const follower = (await world.host.admit('sess-1')) as Record<string, unknown>
    expectNoInstructions(follower)
    expect(follower.reason).toBe('not-leader')
    expect(readJournal(world.stateDir).occurrences[KEY]).toMatchObject({
      state: 'unknown',
      cause: 'no-quorum',
    })

    placement.snapshot = {
      activeLeader: true,
      quorum: true,
      leaderNodeId: 'node-1',
      term: 2,
      epoch: 2,
    }
    const admitted = (await world.host.admit('sess-1')) as Record<string, unknown>
    expect(admitted.admitted).toBe(true)
    expect(admitted.instructions).toBe(maintenancePrompt())
    expect(readJournal(world.stateDir).occurrences[KEY]).toMatchObject({
      state: 'started',
      sessionId: 'sess-1',
      messageId: 'msg-1',
    })
    expect(readJournal(world.stateDir).escalations).toEqual({})
  })

  it('still refuses owner-confirmed unknown occurrences on replay admission', async () => {
    const world = makeWorld({ configured: 'cluster' })
    await world.host.start()
    const binding = readBindings(world.stateDir)[0]
    if (binding === undefined) throw new Error('missing binding')
    world.now = PAST_DEADLINE
    await world.host.reconcile()
    await world.host.incidents({ action: 'confirm', occurrenceKey: KEY })
    world.schedule.deliver(binding.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-1',
    })
    world.now = IN_WINDOW
    const result = (await world.host.admit('sess-1')) as Record<string, unknown>
    expectNoInstructions(result)
    expect(result.reason).toBe('already-recorded')
    expect(readJournal(world.stateDir).occurrences[KEY]).toMatchObject({
      state: 'unknown',
      confirmedByOwner: true,
    })
  })

  it('serves GET status without mutating tasks, journal, bindings, or observations', async () => {
    const writes = { bindings: 0, journal: 0, intents: 0 }
    const world = makeWorld({
      configured: 'cluster',
      repos: twoRepos,
      git: twoGit(),
      config: { repositories: [REPO_A] },
      options: {
        writeBindings: (stateDir, bindings) => {
          writes.bindings += 1
          stateModule.writeBindings(stateDir, bindings)
        },
        writeJournal: (stateDir, journal) => {
          writes.journal += 1
          stateModule.writeJournal(stateDir, journal)
        },
        writeIntents: (stateDir, intents) => {
          writes.intents += 1
          stateModule.writeIntents(stateDir, intents)
        },
      },
    })
    await world.host.start()
    const bindingA = readBindings(world.stateDir)[0]
    const placement = world.placement
    if (bindingA === undefined || placement === undefined) throw new Error('missing setup')
    world.config.repositories = undefined
    placement.observations = [
      {
        id: 'obs-pending',
        taskId: bindingA.taskId,
        occurrenceAt: ANCHOR,
        cause: 'non-leader-active-leader',
        leadership: { activeLeader: true, quorum: true },
        recordedAt: '2026-12-28T09:00:01.000Z',
      },
    ]
    const baseline = {
      creates: world.schedule.creates.length,
      edits: world.schedule.edits.length,
      tasks: world.schedule.tasks.length,
      bindings: writes.bindings,
      journal: writes.journal,
      intents: writes.intents,
      acks: placement.acknowledgeCalls.length,
    }
    const route = createStatusRoute(world.host)
    const response = await route.fetch(
      new Request('http://local.test/api/plugins/dsh-studio-dependencies/status'),
    )
    expect(response.status).toBe(200)
    const payload = (await response.json()) as {
      placement: { status: string; mode: string }
      frequency: string
      nextRunAt: string | null
      repositories: Array<{ workspaceId: string; selected: boolean }>
      escalations: unknown[]
    }
    expect(payload.placement).toMatchObject({ status: 'configured', mode: 'cluster' })
    expect(payload.frequency).toBe('weekly')
    expect(payload.nextRunAt).toBe('2026-12-28T09:00:00.000Z')
    expect(payload.repositories.map((repo) => [repo.workspaceId, repo.selected])).toEqual([
      ['ws-a', true],
      ['ws-b', true],
    ])
    expect(payload.escalations).toEqual([])
    expect(world.schedule.creates.length).toBe(baseline.creates)
    expect(world.schedule.edits.length).toBe(baseline.edits)
    expect(world.schedule.tasks.length).toBe(baseline.tasks)
    expect(writes).toEqual({
      bindings: baseline.bindings,
      journal: baseline.journal,
      intents: baseline.intents,
    })
    expect(placement.acknowledgeCalls.length).toBe(baseline.acks)
    expect(placement.observations.map((observation) => observation.id)).toEqual(['obs-pending'])
    expect(readBindings(world.stateDir)).toHaveLength(1)
  })

  it('computes nextRunAt from active bindings anchors and falls back to the rule only without bindings', async () => {
    const now = Date.parse('2027-01-02T00:00:00.000Z')
    const biweekly = makeWorld({ now })
    stateModule.writeBindings(biweekly.stateDir, [
      bindingFor({
        repoId: REPO_A,
        frequency: 'biweekly',
        timeZone: 'UTC',
        anchorAt: '2026-12-28T09:00:00.000Z',
      }),
    ])
    expect((await biweekly.host.status()).nextRunAt).toBe('2027-01-11T09:00:00.000Z')

    const weekly = makeWorld({
      now,
      config: { frequency: 'monthly' },
    })
    stateModule.writeBindings(weekly.stateDir, [
      bindingFor({
        repoId: REPO_A,
        frequency: 'weekly',
        timeZone: 'UTC',
        anchorAt: '2026-12-28T09:00:00.000Z',
      }),
    ])
    expect((await weekly.host.status()).nextRunAt).toBe('2027-01-04T09:00:00.000Z')

    const monthly = makeWorld({
      now: Date.parse('2027-01-05T10:00:00.000Z'),
      config: { frequency: 'weekly' },
    })
    stateModule.writeBindings(monthly.stateDir, [
      bindingFor({
        repoId: REPO_A,
        frequency: 'monthly',
        timeZone: 'UTC',
        anchorAt: '2026-12-07T09:00:00.000Z',
      }),
    ])
    expect((await monthly.host.status()).nextRunAt).toBe('2027-02-01T09:00:00.000Z')

    const multiple = makeWorld({
      now: Date.parse('2027-01-05T10:00:00.000Z'),
      config: { frequency: 'monthly' },
    })
    stateModule.writeBindings(multiple.stateDir, [
      bindingFor({
        repoId: REPO_A,
        taskId: 'task-w',
        frequency: 'weekly',
        timeZone: 'UTC',
        anchorAt: '2026-12-28T09:00:00.000Z',
      }),
      bindingFor({
        repoId: REPO_B,
        taskId: 'task-b',
        title: 'Repo B',
        frequency: 'biweekly',
        timeZone: 'UTC',
        anchorAt: '2026-12-28T09:00:00.000Z',
      }),
    ])
    expect((await multiple.host.status()).nextRunAt).toBe('2027-01-11T09:00:00.000Z')

    const fallback = makeWorld({
      now: Date.parse('2027-01-05T10:00:00.000Z'),
      config: { frequency: 'monthly' },
    })
    expect((await fallback.host.status()).nextRunAt).toBe('2027-02-01T09:00:00.000Z')
  })

  it('records proven standalone misses only when a confirmed Host interval covers the window', async () => {
    const running = makeWorld()
    await running.host.start()
    running.now = PAST_DEADLINE
    await running.host.reconcile()
    expect(readJournal(running.stateDir).occurrences[KEY]).toMatchObject({
      state: 'skipped',
      reason: 'not-started',
      scope: 'proven',
      provenMiss: true,
    })
    expect(readJournal(running.stateDir).escalations[KEY]?.status).toBe('pending')

    const cleanOff = makeWorld()
    cleanOff.now = BEFORE_WINDOW
    const cleanHost = createDependenciesHost(cleanOff.fake.ctx, cleanOff.config, cleanOff.options)
    await cleanHost.start()
    cleanOff.now = Date.parse('2026-12-28T08:00:00.000Z')
    await cleanHost.stopHostCleanly()
    cleanOff.now = PAST_DEADLINE
    const cleanRestart = createDependenciesHost(
      cleanOff.fake.ctx,
      cleanOff.config,
      cleanOff.options,
    )
    await cleanRestart.start()
    expect(readJournal(cleanOff.stateDir).occurrences[KEY]).toMatchObject({
      state: 'skipped',
      reason: 'host-offline',
    })
    expect(readJournal(cleanOff.stateDir).escalations).toEqual({})

    const crashed = makeWorld()
    crashed.now = BEFORE_WINDOW
    const crashedHost = createDependenciesHost(crashed.fake.ctx, crashed.config, crashed.options)
    await crashedHost.start()
    crashed.now = PAST_DEADLINE
    const crashedRestart = createDependenciesHost(crashed.fake.ctx, crashed.config, crashed.options)
    await crashedRestart.start()
    expect(readJournal(crashed.stateDir).occurrences[KEY]).toMatchObject({
      state: 'unknown',
      reason: 'insufficient-runtime-evidence',
    })
    expect(readJournal(crashed.stateDir).escalations).toEqual({})

    const partial = makeWorld()
    partial.now = BEFORE_WINDOW
    const partialHost = createDependenciesHost(partial.fake.ctx, partial.config, partial.options)
    await partialHost.start()
    partial.now = IN_WINDOW
    await partialHost.stopHostCleanly()
    partial.now = PAST_DEADLINE
    const partialRestart = createDependenciesHost(partial.fake.ctx, partial.config, partial.options)
    await partialRestart.start()
    expect(readJournal(partial.stateDir).occurrences[KEY]).toMatchObject({
      state: 'unknown',
      reason: 'insufficient-runtime-evidence',
    })
    expect(readJournal(partial.stateDir).escalations).toEqual({})

    const stoppedAfter = makeWorld()
    stoppedAfter.now = BEFORE_WINDOW
    const afterHost = createDependenciesHost(
      stoppedAfter.fake.ctx,
      stoppedAfter.config,
      stoppedAfter.options,
    )
    await afterHost.start()
    stoppedAfter.now = Date.parse('2026-12-28T09:20:00.000Z')
    await afterHost.stopHostCleanly()
    stoppedAfter.now = PAST_DEADLINE
    const afterRestart = createDependenciesHost(
      stoppedAfter.fake.ctx,
      stoppedAfter.config,
      stoppedAfter.options,
    )
    await afterRestart.start()
    expect(readJournal(stoppedAfter.stateDir).occurrences[KEY]).toMatchObject({
      state: 'skipped',
      reason: 'not-started',
      scope: 'proven',
    })
    expect(readJournal(stoppedAfter.stateDir).escalations[KEY]?.status).toBe('pending')
  })

  it('passes recorded Host intervals to the runtime evidence seam and respects its verdict', async () => {
    let captured: readonly unknown[] | undefined
    const world = makeWorld({
      now: BEFORE_WINDOW,
      options: {
        runtimeEvidence: (
          _start: number,
          _end: number,
          intervals: readonly unknown[],
        ): RuntimeEvidence => {
          captured = intervals
          return 'unknown'
        },
      },
    })
    await world.host.start()
    world.now = PAST_DEADLINE
    await world.host.reconcile()
    expect(Array.isArray(captured)).toBe(true)
    expect(captured).toHaveLength(1)
    expect(captured?.[0]).toMatchObject({
      startedAt: '2026-12-28T07:00:00.000Z',
    })
    expect(readJournal(world.stateDir).occurrences[KEY]).toMatchObject({
      state: 'unknown',
      reason: 'insufficient-runtime-evidence',
    })
    expect(readJournal(world.stateDir).escalations).toEqual({})
  })

  it('reconciles started occurrences from previous Host processes to interrupted without rerunning', async () => {
    const world = makeWorld()
    await world.host.start()
    const binding = readBindings(world.stateDir)[0]
    if (binding === undefined) throw new Error('missing binding')
    world.schedule.deliver(binding.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-1',
      messageId: 'msg-1',
    })
    world.now = IN_WINDOW
    const admitted = (await world.host.admit('sess-1')) as Record<string, unknown>
    expect(admitted.admitted).toBe(true)
    expect(
      (readJournal(world.stateDir).occurrences[KEY] as unknown as Record<string, unknown>)
        .processId,
    ).toBeTypeOf('string')

    world.now = IN_WINDOW + 60_000
    const restarted = createDependenciesHost(world.fake.ctx, world.config, {
      ...world.options,
      hostProcessId: 'next-host-process',
    })
    await restarted.start()
    const occurrence = readJournal(world.stateDir).occurrences[KEY]
    expect(occurrence).toMatchObject({ state: 'unknown', reason: 'interrupted' })
    expect(readJournal(world.stateDir).escalations).toEqual({})
    const replay = (await restarted.admit('sess-1')) as Record<string, unknown>
    expectNoInstructions(replay)
    expect(replay.reason).toBe('already-recorded')
    expect(readJournal(world.stateDir).occurrences[KEY]?.state).toBe('unknown')
    expect(Object.keys(readJournal(world.stateDir).occurrences)).toEqual([KEY])
  })

  it('keeps an active started occurrence of the current process across reconcile', async () => {
    const world = makeWorld()
    await world.host.start()
    const binding = readBindings(world.stateDir)[0]
    if (binding === undefined) throw new Error('missing binding')
    world.schedule.deliver(binding.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-1',
    })
    world.now = IN_WINDOW
    expect(((await world.host.admit('sess-1')) as Record<string, unknown>).admitted).toBe(true)
    world.now = IN_WINDOW + 60_000
    await world.host.reconcile()
    expect(readJournal(world.stateDir).occurrences[KEY]).toMatchObject({
      state: 'started',
      sessionId: 'sess-1',
    })
  })

  it('marks legacy started occurrences older than the current Host start as interrupted', async () => {
    const world = makeWorld({ now: Date.parse('2026-12-28T09:10:00.000Z') })
    stateModule.writeJournal(world.stateDir, {
      ...emptyJournal(),
      occurrences: {
        [KEY]: {
          occurrenceKey: KEY,
          repoId: REPO_A,
          repository: 'Repo A',
          scheduledAt: ANCHOR,
          state: 'started',
          startedAt: '2026-12-28T09:05:00.000Z',
          updatedAt: '2026-12-28T09:05:00.000Z',
          sessionId: 'sess-legacy',
        },
      },
    })
    await world.host.start()
    expect(readJournal(world.stateDir).occurrences[KEY]).toMatchObject({
      state: 'unknown',
      reason: 'interrupted',
    })
  })

  it('persists a creation intent before create and adopts an existing task after a binding write failure', async () => {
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
    const placement = world.placement
    if (placement === undefined) throw new Error('missing placement')
    expect(placement.createCalls).toHaveLength(1)
    expect(world.schedule.tasks).toHaveLength(1)
    expect(readBindings(world.stateDir)).toEqual([])
    expect(stateModule.readIntents(world.stateDir)).toHaveLength(1)
    const taskId = world.schedule.tasks[0]?.id as string
    placement.leaderOnly.delete(taskId)

    failBindings = false
    await world.host.reconcile()
    expect(placement.createCalls).toHaveLength(1)
    expect(world.schedule.creates).toHaveLength(1)
    expect(world.schedule.tasks).toHaveLength(1)
    const bindings = readBindings(world.stateDir)
    expect(bindings).toHaveLength(1)
    expect(bindings[0]?.taskId).toBe(taskId)
    expect(stateModule.readIntents(world.stateDir)).toEqual([])
    expect(placement.isLeaderOnly(taskId)).toBe(true)
    expect(placement.setCalls).toContain(taskId)
  })

  it('does not create a task when persisting the creation intent fails', async () => {
    let failIntents = true
    const world = makeWorld({
      configured: 'cluster',
      options: {
        writeIntents: (stateDir, intents) => {
          if (failIntents) throw new Error('injected intent write failure')
          stateModule.writeIntents(stateDir, intents)
        },
      },
    })
    await world.host.start()
    expect(world.placement?.createCalls).toEqual([])
    expect(world.schedule.tasks).toEqual([])
    expect(readBindings(world.stateDir)).toEqual([])

    failIntents = false
    await world.host.reconcile()
    expect(world.placement?.createCalls).toHaveLength(1)
    expect(world.schedule.tasks).toHaveLength(1)
    expect(readBindings(world.stateDir)).toHaveLength(1)
    expect(stateModule.readIntents(world.stateDir)).toEqual([])
  })

  it('reconciles on timer ticks for placement loss and missed occurrences, and clears the timer on dispose', async () => {
    const placementWorld = applyWorld({ configured: 'cluster' })
    await placementWorld.fake.fetchStatus()
    expect(placementWorld.schedule.tasks).toHaveLength(1)
    expect(placementWorld.fake.timers[0]?.delay).toBe(250)
    expect(placementWorld.fake.activeTimerCount()).toBe(1)
    placementWorld.fake.setService('automationPlacement', undefined)
    placementWorld.fake.fireTimers()
    await placementWorld.fake.fetchStatus()
    expect(placementWorld.schedule.tasks.every((task) => task.status === 'paused')).toBe(true)
    expect(
      readBindings(placementWorld.stateDir).every((binding) => binding.pausedByPlugin === true),
    ).toBe(true)

    placementWorld.fake.setService('automationPlacement', placementWorld.placement)
    placementWorld.fake.emit('schedule/changed')
    await placementWorld.fake.fetchStatus()
    expect(placementWorld.schedule.tasks.every((task) => task.status === 'active')).toBe(true)
    await placementWorld.fake.dispose()
    expect(placementWorld.fake.activeTimerCount()).toBe(0)
    expect(placementWorld.fake.timers.every((timer) => timer.cleared)).toBe(true)

    const missedWorld = applyWorld()
    await missedWorld.fake.fetchStatus()
    expect(readBindings(missedWorld.stateDir)).toHaveLength(1)
    missedWorld.now = PAST_DEADLINE
    missedWorld.fake.fireTimers()
    await missedWorld.fake.fetchStatus()
    const missed = readJournal(missedWorld.stateDir)
    expect(missed.occurrences[KEY]).toMatchObject({
      state: 'skipped',
      reason: 'not-started',
      scope: 'proven',
    })
    expect(missed.escalations[KEY]?.status).toBe('pending')
  })

  it('logs background reconciliation errors without crashing the Host', async () => {
    let failJournal = false
    const world = applyWorld({
      configured: 'cluster',
      options: {
        writeJournal: (stateDir, journal) => {
          if (failJournal) throw new Error('injected timer journal failure')
          stateModule.writeJournal(stateDir, journal)
        },
      },
    })
    await world.fake.fetchStatus()
    expect(world.schedule.tasks).toHaveLength(1)
    failJournal = true
    world.now = START + 60_000
    world.fake.fireTimers()
    const failed = await world.fake.fetchStatus()
    expect(failed.status).toBe(200)
    expect(world.logs.some((message) => /reconcil|fail/i.test(message))).toBe(true)
    expect(world.fake.activeTimerCount()).toBe(1)
    failJournal = false
    world.now = START + 120_000
    world.fake.fireTimers()
    expect((await world.fake.fetchStatus()).status).toBe(200)
  })

  it('reaps a started occurrence when the injected live-session check fails', async () => {
    let live = true
    const world = makeWorld({
      options: {
        sessionLive: (sessionId: string) => {
          expect(sessionId).toBe('sess-1')
          return live
        },
      },
    })
    await world.host.start()
    const binding = readBindings(world.stateDir)[0]
    if (binding === undefined) throw new Error('missing binding')
    world.schedule.deliver(binding.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-1',
    })
    world.now = IN_WINDOW
    expect(((await world.host.admit('sess-1')) as Record<string, unknown>).admitted).toBe(true)
    world.now = IN_WINDOW + 60_000
    await world.host.reconcile()
    expect(readJournal(world.stateDir).occurrences[KEY]?.state).toBe('started')
    live = false
    await world.host.reconcile()
    expect(readJournal(world.stateDir).occurrences[KEY]).toMatchObject({
      state: 'unknown',
      reason: 'interrupted',
    })
  })

  it('records clean Host stop availability on shutdown disposal', async () => {
    const world = applyWorld({ entry: loaderEntry({ rootUid: null }) })
    await world.fake.fetchStatus()
    expect(world.schedule.tasks).toHaveLength(1)
    world.now = START + 60_000
    await world.fake.dispose()
    const intervals = readJournal(world.stateDir).hostIntervals ?? []
    expect(intervals.length).toBeGreaterThan(0)
    expect(intervals[intervals.length - 1]?.stoppedAt).toBe(new Date(START + 60_000).toISOString())
  })
})
