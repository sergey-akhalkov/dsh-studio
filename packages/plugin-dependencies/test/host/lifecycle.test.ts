import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../../src/host/index.ts'
import { classifyDisposal, type LoaderEntryLike } from '../../src/host/lifecycle.ts'
import { bootstrapPrompt, taskTitleFor } from '../../src/host/prompts.ts'
import { canonicalRepositoryId, type GitRunner } from '../../src/host/repositories.ts'
import {
  createDependenciesHost,
  type DependenciesRuntime,
  type HostOptions,
} from '../../src/host/runtime.ts'
import { buildTiming, nextOccurrence, scheduleRevision } from '../../src/host/schedule-rule.ts'
import { readBindings, readJournal } from '../../src/host/state.ts'
import {
  cleanupTemp,
  configureCluster,
  corruptClusterStatus,
  createFakeContext,
  FakePlacement,
  FakeSchedule,
  FIXED_NOW,
  fakeGit,
  loaderEntry,
  registryOf,
  removeCluster,
  type TestWorkspace,
  tempDir,
} from './fakes.ts'

const winPath = (drive: string, tail: string): string => drive + ':' + tail

afterEach(cleanupTemp)

const REPO_A = canonicalRepositoryId('github.com/org/repoa')
const REPO_B = canonicalRepositoryId('github.com/org/repob')

const defaultRepos: readonly TestWorkspace[] = [
  { id: 'ws-a', title: 'Repo A', path: winPath('C', '\\work\\repo-a') },
  { id: 'ws-b', title: 'Repo B', path: winPath('C', '\\work\\repo-b') },
]

const defaultGit = () =>
  fakeGit({
    [winPath('C', '\\work\\repo-a')]: { git: true, remote: 'https://github.com/Org/RepoA.git' },
    [winPath('C', '\\work\\repo-b')]: { git: true, remote: 'https://github.com/Org/RepoB.git' },
  })

interface World {
  readonly root: string
  readonly stateDir: string
  readonly remoteDir: string
  readonly schedule: FakeSchedule
  readonly placement: FakePlacement | undefined
  readonly fake: ReturnType<typeof createFakeContext>
  readonly config: Record<string, unknown>
  readonly options: HostOptions
  readonly logs: string[]
  now: number
  host: DependenciesRuntime
}

function makeWorld(
  input: {
    readonly root?: string
    readonly configured?: 'cluster' | 'removed' | 'unknown'
    readonly withPlacement?: boolean
    readonly repos?: readonly TestWorkspace[]
    readonly git?: HostOptions['git']
    readonly config?: Record<string, unknown>
    readonly now?: number
    readonly entry?: LoaderEntryLike
    readonly placement?: FakePlacement
    readonly schedule?: FakeSchedule
  } = {},
): World {
  const root = input.root ?? tempDir()
  const stateDir = join(root, 'dependencies')
  const remoteDir = join(root, 'remote-agents')
  if (input.configured === 'cluster') configureCluster(remoteDir)
  if (input.configured === 'removed') removeCluster(remoteDir, { removalId: 'removal-1' })
  if (input.configured === 'unknown') corruptClusterStatus(remoteDir)
  const schedule = input.schedule ?? new FakeSchedule()
  const placement =
    input.placement ?? (input.withPlacement === false ? undefined : new FakePlacement(schedule))
  const fake = createFakeContext({
    schedule,
    placement,
    workspaceRegistry: registryOf(input.repos ?? defaultRepos),
    entry: input.entry,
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
    now: input.now ?? FIXED_NOW,
  } as World
  const options: HostOptions = {
    stateDir,
    now: () => world.now,
    timeZone: 'UTC',
    git: input.git ?? defaultGit(),
    log: (message: string) => logs.push(message),
  }
  ;(world as { options: HostOptions }).options = options
  ;(world as { host: DependenciesRuntime }).host = createDependenciesHost(
    fake.ctx,
    world.config,
    options,
  )
  return world
}

describe('Dependencies task provisioning and lifecycle', () => {
  it('creates cluster leader-only tasks through createLeaderTask with new targets and bootstrap prompt', async () => {
    const longTitle = `Very long repository title ${'x'.repeat(130)}`
    const world = makeWorld({
      configured: 'cluster',
      repos: [
        { id: 'ws-a', title: 'Repo A', path: winPath('C', '\\work\\repo-a') },
        { id: 'ws-b', title: longTitle, path: winPath('C', '\\work\\repo-b') },
      ],
    })
    await world.host.start()

    expect(world.placement?.createCalls).toHaveLength(2)
    const first = world.placement?.createCalls[0]
    expect(first?.prompt).toBe(bootstrapPrompt())
    expect(first?.prompt).toContain('dependencies_admit')
    expect(first?.timing).toEqual(buildTiming('weekly', 'UTC', '2027-01-04T09:00:00.000Z'))
    expect(first?.target).toEqual({ kind: 'new', create: { workspaceId: 'ws-a' } })
    expect(first?.title).toBe('Dependencies — Repo A')

    const second = world.placement?.createCalls[1]
    expect(second?.title.startsWith('Dependencies — ')).toBe(true)
    expect(second?.title.length).toBeLessThanOrEqual(120)
    expect(second?.target).toEqual({ kind: 'new', create: { workspaceId: 'ws-b' } })
    expect(taskTitleFor(longTitle).length).toBeLessThanOrEqual(120)
    expect(taskTitleFor(longTitle)).toContain('…')

    expect(world.schedule.tasks).toHaveLength(2)
    for (const task of world.schedule.tasks) {
      expect(world.placement?.isLeaderOnly(task.id)).toBe(true)
    }

    const anchorAt = '2027-01-04T09:00:00.000Z'
    const revision = scheduleRevision('weekly', 'UTC', anchorAt)
    const bindings = readBindings(world.stateDir)
    expect(bindings.map((binding) => binding.repoId).sort()).toEqual([REPO_A, REPO_B].sort())
    const bindingA = bindings.find((binding) => binding.repoId === REPO_A)
    expect(bindingA).toMatchObject({
      repoId: REPO_A,
      workspaceId: 'ws-a',
      title: 'Repo A',
      frequency: 'weekly',
      timeZone: 'UTC',
      anchorAt,
      scheduleRevision: revision,
      createdAt: '2026-12-30T10:00:00.000Z',
    })
    expect(bindingA?.taskId).toBe(
      world.schedule.tasks.find((task) => task.target.create?.workspaceId === 'ws-a')?.id,
    )
    expect(bindingA?.promptHash.length).toBeGreaterThan(0)
    expect(readJournal(world.stateDir).hostStartedAt).toBe('2026-12-30T10:00:00.000Z')
  })

  it('restart reuses stored bindings, ensures leader-only marks, and creates no duplicate tasks', async () => {
    const world = makeWorld({ configured: 'cluster' })
    await world.host.start()
    const firstCreates = world.placement?.createCalls.length ?? 0
    const firstTaskIds = world.schedule.tasks.map((task) => task.id).sort()
    expect(firstCreates).toBe(2)
    expect(world.placement?.setCalls).toEqual([])

    const host2 = createDependenciesHost(world.fake.ctx, world.config, world.options)
    await host2.start()

    expect(world.placement?.createCalls).toHaveLength(2)
    expect(world.schedule.creates).toHaveLength(2)
    expect(world.schedule.tasks.map((task) => task.id).sort()).toEqual(firstTaskIds)
    expect(world.placement?.setCalls.slice().sort()).toEqual(firstTaskIds)
    expect(readBindings(world.stateDir)).toHaveLength(2)
    expect(world.placement?.leaderOnly.size).toBe(2)
  })

  it('creates ordinary local Schedule tasks for a fresh unconfigured machine', async () => {
    const world = makeWorld({ withPlacement: true })
    await world.host.start()

    expect(world.placement?.createCalls).toEqual([])
    expect(world.placement?.setCalls).toEqual([])
    expect(world.schedule.creates).toHaveLength(2)
    for (const request of world.schedule.creates) {
      expect(request.prompt).toBe(bootstrapPrompt())
      expect(request.timing).toEqual(buildTiming('weekly', 'UTC', '2027-01-04T09:00:00.000Z'))
      expect(request.target?.kind).toBe('new')
    }
    expect(
      world.schedule.creates.map((request) => request.target?.create?.workspaceId).sort(),
    ).toEqual(['ws-a', 'ws-b'])
    expect(world.placement?.leaderOnly.size).toBe(0)
    expect(readBindings(world.stateDir)).toHaveLength(2)
    const placement = (await world.host.status()).placement
    expect(placement.mode).toBe('standalone')
    expect(placement.status).toBe('unconfigured')
  })

  it('pauses owned tasks and creates no fallback when a configured cluster lacks placement', async () => {
    const world = makeWorld({
      withPlacement: false,
      config: { repositories: [REPO_A] },
    })
    await world.host.start()
    expect(world.schedule.tasks).toHaveLength(1)
    const taskA = world.schedule.tasks[0]
    expect(taskA?.status).toBe('active')

    configureCluster(world.remoteDir)
    world.config.repositories = undefined
    await world.host.reconcile()

    expect(world.schedule.tasks).toHaveLength(1)
    expect(world.schedule.tasks[0]?.status).toBe('paused')
    expect(world.schedule.creates).toHaveLength(1)
    const bindings = readBindings(world.stateDir)
    expect(bindings).toHaveLength(1)
    expect(bindings[0]).toMatchObject({ repoId: REPO_A, pausedByPlugin: true, taskId: taskA?.id })
    const placement = (await world.host.status()).placement
    expect(placement).toMatchObject({
      status: 'configured',
      mode: 'blocked',
      providerAvailable: false,
    })
  })

  it('pauses owned tasks and creates none when setup status is unknown', async () => {
    const world = makeWorld({ withPlacement: false, config: { repositories: [REPO_A] } })
    await world.host.start()
    expect(world.schedule.tasks).toHaveLength(1)

    corruptClusterStatus(world.remoteDir)
    world.config.repositories = undefined
    await world.host.reconcile()

    expect(world.schedule.tasks).toHaveLength(1)
    expect(world.schedule.tasks[0]?.status).toBe('paused')
    expect(world.schedule.creates).toHaveLength(1)
    expect(readBindings(world.stateDir)[0]).toMatchObject({ pausedByPlugin: true })
    const placement = (await world.host.status()).placement
    expect(placement.status).toBe('unknown')
    expect(placement.mode).toBe('blocked')
    expect(placement.reason).not.toBeNull()
  })

  it('requires confirmation after cluster removal and creates ordinary tasks only after it', async () => {
    const world = makeWorld({ configured: 'cluster' })
    await world.host.start()
    expect(world.placement?.createCalls).toHaveLength(2)
    const taskIds = world.schedule.tasks.map((task) => task.id).sort()
    expect(world.placement?.leaderOnly.size).toBe(2)

    removeCluster(world.remoteDir, { removalId: 'removal-1' })
    await world.host.reconcile()

    expect(world.schedule.tasks.every((task) => task.status === 'paused')).toBe(true)
    expect(world.schedule.creates).toHaveLength(2)
    expect(readBindings(world.stateDir).every((binding) => binding.pausedByPlugin === true)).toBe(
      true,
    )
    expect(world.placement?.leaderOnly.size).toBe(2)
    const blocked = (await world.host.status()).placement
    expect(blocked).toMatchObject({
      status: 'unconfigured',
      mode: 'blocked',
      previouslyConfigured: true,
      confirmationRequired: true,
      confirmationId: 'removal-1',
    })

    world.config.standaloneConfirmedFor = 'removal-1'
    await world.host.reconcile()

    expect(world.schedule.tasks.every((task) => task.status === 'active')).toBe(true)
    expect(world.schedule.tasks.map((task) => task.id).sort()).toEqual(taskIds)
    expect(world.schedule.creates).toHaveLength(2)
    expect(world.placement?.leaderOnly.size).toBe(0)
    expect(world.placement?.clearCalls.slice().sort()).toEqual(taskIds)
    expect(readBindings(world.stateDir).every((binding) => binding.pausedByPlugin !== true)).toBe(
      true,
    )
    expect((await world.host.status()).placement).toMatchObject({
      status: 'unconfigured',
      mode: 'standalone',
      previouslyConfigured: true,
      confirmationRequired: false,
      confirmationId: null,
    })

    removeCluster(world.remoteDir, { removalId: 'removal-2' })
    await world.host.reconcile()
    expect(world.schedule.tasks.every((task) => task.status === 'paused')).toBe(true)
    const laterRemoval = (await world.host.status()).placement
    expect(laterRemoval).toMatchObject({
      mode: 'blocked',
      confirmationRequired: true,
      confirmationId: 'removal-2',
    })
  })

  it('creates ordinary tasks after explicit confirmation with no prior task bindings', async () => {
    const world = makeWorld({ configured: 'removed', withPlacement: true })
    await world.host.start()
    expect(world.schedule.tasks).toHaveLength(0)
    expect(readBindings(world.stateDir)).toHaveLength(0)

    world.config.standaloneConfirmedFor = 'removal-1'
    await world.host.reconcile()

    expect(world.placement?.createCalls).toEqual([])
    expect(world.schedule.creates).toHaveLength(2)
    expect(world.schedule.tasks).toHaveLength(2)
    expect(world.placement?.leaderOnly.size).toBe(0)
    expect(readBindings(world.stateDir)).toHaveLength(2)
  })

  it('updates timing on frequency change, prompt edits, workspace changes, and recreates missing tasks', async () => {
    const world = makeWorld({
      configured: 'cluster',
      repos: [
        { id: 'ws-a', title: 'Repo A', path: winPath('C', '\\work\\repo-a') },
        { id: 'ws-a2', title: 'Repo A duplicate', path: winPath('C', '\\work\\repo-a-2') },
      ],
      git: fakeGit({
        [winPath('C', '\\work\\repo-a')]: { git: true, remote: 'https://github.com/Org/RepoA.git' },
        [winPath('C', '\\work\\repo-a-2')]: { git: true, remote: 'git@github.com:org/repoa.git' },
      }),
    })
    await world.host.start()
    expect(world.schedule.tasks).toHaveLength(1)
    const taskId = world.schedule.tasks[0]?.id as string
    const initial = readBindings(world.stateDir)[0]
    expect(initial?.workspaceId).toBe('ws-a')

    world.config.frequency = 'monthly'
    await world.host.reconcile()
    const monthlyAnchor = nextOccurrence(
      'monthly',
      'UTC',
      undefined,
      new Date(world.now),
    ).toISOString()
    expect(monthlyAnchor).toBe('2027-01-04T09:00:00.000Z')
    expect(world.schedule.tasks).toHaveLength(1)
    expect(world.schedule.tasks[0]?.id).toBe(taskId)
    expect(world.schedule.tasks[0]?.timing).toEqual(buildTiming('monthly', 'UTC', monthlyAnchor))
    const monthlyBinding = readBindings(world.stateDir)[0]
    expect(monthlyBinding).toMatchObject({
      frequency: 'monthly',
      anchorAt: monthlyAnchor,
      scheduleRevision: scheduleRevision('monthly', 'UTC', monthlyAnchor),
    })
    expect(monthlyBinding?.scheduleRevision).not.toBe(initial?.scheduleRevision)

    world.now = Date.parse('2027-01-05T10:00:00.000Z')
    world.config.frequency = 'weekly'
    await world.host.reconcile()
    const weeklyAnchor = nextOccurrence(
      'weekly',
      'UTC',
      undefined,
      new Date(world.now),
    ).toISOString()
    expect(weeklyAnchor).toBe('2027-01-11T09:00:00.000Z')
    expect(world.schedule.tasks[0]?.timing).toEqual({
      kind: 'weekly',
      weekly: { weekdays: [1], time: '09:00:00', time_zone: 'UTC' },
    })
    expect(readBindings(world.stateDir)[0]).toMatchObject({
      frequency: 'weekly',
      anchorAt: weeklyAnchor,
    })
    expect(world.placement?.createCalls).toHaveLength(1)

    world.fake.setService(
      'workspaceRegistry',
      registryOf([{ id: 'ws-a2', title: 'Repo A moved', path: winPath('C', '\\work\\repo-a-2') }]),
    )
    await world.host.reconcile()
    expect(world.schedule.tasks).toHaveLength(1)
    expect(world.schedule.creates).toHaveLength(1)
    expect(world.schedule.tasks[0]?.target).toEqual({
      kind: 'new',
      create: { workspaceId: 'ws-a2' },
    })
    expect(readBindings(world.stateDir)[0]?.workspaceId).toBe('ws-a2')

    const task = world.schedule.task(taskId) as NonNullable<ReturnType<FakeSchedule['task']>>
    await world.schedule.edit({
      id: taskId,
      action: 'update',
      patch: { prompt: 'stale prompt' },
      expectedUpdatedAt: task.updatedAt,
    })
    await world.host.reconcile()
    expect(world.schedule.task(taskId)?.prompt).toBe(bootstrapPrompt())

    const index = world.schedule.tasks.findIndex((entry) => entry.id === taskId)
    world.schedule.tasks.splice(index, 1)
    await world.host.reconcile()
    expect(world.schedule.creates).toHaveLength(2)
    expect(world.placement?.createCalls).toHaveLength(2)
    const recreated = readBindings(world.stateDir)
    expect(recreated).toHaveLength(1)
    expect(recreated[0]?.taskId).not.toBe(taskId)
    expect(world.schedule.tasks).toHaveLength(1)
    expect(world.placement?.isLeaderOnly(recreated[0]?.taskId as string)).toBe(true)
  })

  it('deselecting a repository deletes only its owned task, clears its mark, and keeps user tasks', async () => {
    const world = makeWorld({ configured: 'cluster' })
    await world.host.start()
    const ownedByWorkspace = new Map(
      readBindings(world.stateDir).map((binding) => [binding.workspaceId, binding]),
    )
    const bindingA = ownedByWorkspace.get('ws-a')
    const bindingB = ownedByWorkspace.get('ws-b')
    expect(bindingA).toBeDefined()
    expect(bindingB).toBeDefined()

    const userTask = await world.schedule.create({
      title: 'User task',
      prompt: 'Do user work',
      timing: buildTiming('weekly', 'UTC', '2027-01-04T09:00:00.000Z'),
      target: { kind: 'new_once' },
    })

    world.config.repositories = [REPO_A]
    await world.host.reconcile()

    expect(world.schedule.task(bindingB?.taskId as string)).toBeUndefined()
    expect(world.schedule.task(bindingA?.taskId as string)?.status).toBe('active')
    expect(world.schedule.task(userTask.id)?.status).toBe('active')
    expect(world.placement?.clearCalls).toContain(bindingB?.taskId)
    expect(world.placement?.leaderOnly.has(bindingB?.taskId as string)).toBe(false)
    expect(readBindings(world.stateDir).map((binding) => binding.repoId)).toEqual([REPO_A])

    world.config.repositories = []
    await world.host.reconcile()
    expect(world.schedule.task(bindingA?.taskId as string)).toBeUndefined()
    expect(world.schedule.tasks.map((task) => task.id)).toEqual([userTask.id])
    expect(world.placement?.clearCalls).toContain(bindingA?.taskId)
    expect(readBindings(world.stateDir)).toEqual([])
  })

  it('keeps owned tasks through a transient workspace registry failure', async () => {
    const world = makeWorld({ configured: 'cluster' })
    await world.host.start()
    const originalBindings = readBindings(world.stateDir)
    const originalTaskIds = originalBindings.map((binding) => binding.taskId)
    expect(originalBindings).toHaveLength(2)

    world.fake.setService('workspaceRegistry', {
      list: () => {
        throw new Error('workspace registry offline')
      },
    })
    await world.host.reconcile()

    expect(world.schedule.tasks).toHaveLength(2)
    expect(world.schedule.tasks.every((task) => task.status === 'active')).toBe(true)
    expect(readBindings(world.stateDir).map((binding) => binding.taskId)).toEqual(originalTaskIds)
    expect(world.schedule.creates).toHaveLength(2)
    await expect(world.host.status()).rejects.toThrow(/Workspace registry is unavailable/)

    world.fake.setService('workspaceRegistry', registryOf(defaultRepos))
    await world.host.reconcile()
    expect(world.schedule.creates).toHaveLength(2)
    expect(world.schedule.tasks.map((task) => task.id)).toEqual(originalTaskIds)
    expect(readBindings(world.stateDir).map((binding) => binding.taskId)).toEqual(originalTaskIds)
    expect((await world.host.status()).repositories).toHaveLength(2)
  })

  it('keeps owned tasks when Git probing fails or the checkout is missing', async () => {
    let mode: 'ok' | 'throw' | 'missing' | 'non-git' = 'ok'
    const probe: GitRunner = async (cwd, args) => {
      if (mode === 'throw') throw new Error('git is unavailable')
      if (mode === 'missing') {
        return {
          code: 128,
          stdout: '',
          stderr: 'fatal: cannot change to path: No such file or directory',
        }
      }
      if (mode === 'non-git') {
        return { code: 128, stdout: '', stderr: 'fatal: not a git repository' }
      }
      return defaultGit()(cwd, args)
    }
    const world = makeWorld({ configured: 'cluster', git: probe })
    await world.host.start()
    const originalBindings = readBindings(world.stateDir)
    const originalTaskIds = originalBindings.map((binding) => binding.taskId)
    expect(originalTaskIds).toHaveLength(2)

    for (const nextMode of ['throw', 'missing', 'non-git'] as const) {
      mode = nextMode
      await world.host.reconcile()
      expect(world.schedule.tasks).toHaveLength(2)
      expect(world.schedule.tasks.every((task) => task.status === 'active')).toBe(true)
      expect(world.schedule.task(originalTaskIds[0] as string)).toBeDefined()
      expect(world.schedule.task(originalTaskIds[1] as string)).toBeDefined()
      expect(readBindings(world.stateDir).map((binding) => binding.taskId)).toEqual(originalTaskIds)
      expect(world.schedule.creates).toHaveLength(2)
      expect(world.schedule.edits).toHaveLength(0)
    }

    mode = 'ok'
    await world.host.reconcile()
    expect(world.schedule.creates).toHaveLength(2)
    expect(world.schedule.tasks.map((task) => task.id)).toEqual(originalTaskIds)
    expect(readBindings(world.stateDir).map((binding) => binding.taskId)).toEqual(originalTaskIds)
  })

  it('uses the active placement service or Remote agents row stateDir', async () => {
    const serviceRoot = tempDir()
    const serviceDir = join(serviceRoot, 'custom-remote')
    configureCluster(serviceDir)
    const serviceSchedule = new FakeSchedule()
    const servicePlacement = new FakePlacement(serviceSchedule)
    servicePlacement.stateDir = serviceDir
    const serviceFake = createFakeContext({
      schedule: serviceSchedule,
      placement: servicePlacement,
      workspaceRegistry: registryOf(defaultRepos),
    })
    const serviceHost = createDependenciesHost(
      serviceFake.ctx,
      {},
      {
        stateDir: join(serviceRoot, 'dependencies'),
        now: () => FIXED_NOW,
        timeZone: 'UTC',
        git: defaultGit(),
        log: () => undefined,
        home: serviceRoot,
        env: { DSH_HOME: join(serviceRoot, 'dsh-home') },
      },
    )
    await serviceHost.start()
    expect((await serviceHost.status()).placement.mode).toBe('cluster')
    expect(servicePlacement.createCalls).toHaveLength(2)

    const loaderRoot = tempDir()
    const loaderDir = join(loaderRoot, 'custom-remote')
    configureCluster(loaderDir)
    const loaderSchedule = new FakeSchedule()
    const loaderFake = createFakeContext({
      schedule: loaderSchedule,
      workspaceRegistry: registryOf(defaultRepos),
    })
    loaderFake.setService('loader', {
      entries: () => [
        {
          options: {
            id: 'dsh-studio-remote-agents',
            config: { stateDir: loaderDir },
          },
        },
      ],
    })
    const loaderHost = createDependenciesHost(
      loaderFake.ctx,
      {},
      {
        stateDir: join(loaderRoot, 'dependencies'),
        now: () => FIXED_NOW,
        timeZone: 'UTC',
        git: defaultGit(),
        log: () => undefined,
        home: loaderRoot,
        env: { DSH_HOME: join(loaderRoot, 'dsh-home') },
      },
    )
    await loaderHost.start()
    const loaderStatus = await loaderHost.status()
    expect(loaderStatus.placement).toMatchObject({
      status: 'configured',
      mode: 'blocked',
      providerAvailable: false,
    })
    expect(loaderSchedule.tasks).toHaveLength(0)
  })

  it('pauses on placement loss and resumes when placement returns', async () => {
    const world = makeWorld({ configured: 'cluster' })
    await world.host.start()
    expect(world.schedule.tasks).toHaveLength(2)
    expect(world.schedule.tasks.every((task) => task.status === 'active')).toBe(true)

    world.fake.setService('automationPlacement', undefined)
    await world.host.reconcile()
    expect(world.schedule.tasks.every((task) => task.status === 'paused')).toBe(true)
    expect(world.schedule.creates).toHaveLength(2)
    expect(readBindings(world.stateDir).every((binding) => binding.pausedByPlugin === true)).toBe(
      true,
    )
    const blocked = (await world.host.status()).placement
    expect(blocked).toMatchObject({ mode: 'blocked', providerAvailable: false })

    world.fake.setService('automationPlacement', world.placement)
    await world.host.reconcile()
    expect(world.schedule.tasks.every((task) => task.status === 'active')).toBe(true)
    expect(readBindings(world.stateDir).every((binding) => binding.pausedByPlugin !== true)).toBe(
      true,
    )
    expect(world.schedule.creates).toHaveLength(2)
  })

  it('removes deselected, removed-Workspace, and replaced-identity tasks while placement is blocked', async () => {
    const deselect = makeWorld({ configured: 'cluster' })
    await deselect.host.start()
    const deselectBindings = new Map(
      readBindings(deselect.stateDir).map((binding) => [binding.workspaceId, binding]),
    )
    const bindingA = deselectBindings.get('ws-a')
    const bindingB = deselectBindings.get('ws-b')
    expect(bindingA).toBeDefined()
    expect(bindingB).toBeDefined()
    corruptClusterStatus(deselect.remoteDir)
    deselect.config.repositories = [REPO_A]
    await deselect.host.reconcile()
    expect(deselect.schedule.task(bindingB?.taskId as string)).toBeUndefined()
    expect(deselect.placement?.isLeaderOnly(bindingB?.taskId as string)).toBe(false)
    expect(deselect.placement?.clearCalls).toContain(bindingB?.taskId)
    expect(deselect.schedule.task(bindingA?.taskId as string)?.status).toBe('paused')
    expect(readBindings(deselect.stateDir).map((binding) => binding.repoId)).toEqual([REPO_A])
    expect(readBindings(deselect.stateDir)[0]?.pausedByPlugin).toBe(true)

    const removed = makeWorld({ configured: 'cluster' })
    await removed.host.start()
    const removedBindings = new Map(
      readBindings(removed.stateDir).map((binding) => [binding.workspaceId, binding]),
    )
    const removedA = removedBindings.get('ws-a')
    const removedB = removedBindings.get('ws-b')
    expect(removedA).toBeDefined()
    expect(removedB).toBeDefined()
    corruptClusterStatus(removed.remoteDir)
    removed.fake.setService('workspaceRegistry', registryOf([defaultRepos[0] as TestWorkspace]))
    await removed.host.reconcile()
    expect(removed.schedule.task(removedB?.taskId as string)).toBeUndefined()
    expect(removed.placement?.isLeaderOnly(removedB?.taskId as string)).toBe(false)
    expect(readBindings(removed.stateDir).map((binding) => binding.workspaceId)).toEqual(['ws-a'])
    expect(removed.schedule.task(removedA?.taskId as string)?.status).toBe('paused')

    const identity = makeWorld({ configured: 'cluster', repos: [defaultRepos[0] as TestWorkspace] })
    await identity.host.start()
    const oldTaskId = identity.schedule.tasks[0]?.id as string
    corruptClusterStatus(identity.remoteDir)
    ;(identity.options as { git?: HostOptions['git'] }).git = fakeGit({
      [winPath('C', '\\work\\repo-a')]: {
        git: true,
        remote: 'https://github.com/Org/RepoA2.git',
      },
    })
    await identity.host.reconcile()
    expect(identity.schedule.task(oldTaskId)).toBeUndefined()
    expect(identity.placement?.isLeaderOnly(oldTaskId)).toBe(false)
    expect(identity.schedule.tasks).toHaveLength(0)
  })

  it('keeps an explicit selection and does not silently enable a newly registered Workspace', async () => {
    const world = makeWorld({
      withPlacement: false,
      repos: [defaultRepos[0] as TestWorkspace],
      config: { repositories: [REPO_A] },
    })
    await world.host.start()
    expect(world.schedule.tasks).toHaveLength(1)

    world.fake.setService('workspaceRegistry', registryOf(defaultRepos))
    await world.host.reconcile()
    expect(world.schedule.tasks).toHaveLength(1)
    expect(world.schedule.creates).toHaveLength(1)
    expect(readBindings(world.stateDir).map((binding) => binding.repoId)).toEqual([REPO_A])
    const status = await world.host.status()
    expect(status.repositories.map((repo) => [repo.workspaceId, repo.selected])).toEqual([
      ['ws-a', true],
      ['ws-b', false],
    ])
  })
  it('reconciles live volatile config changes from loader/volatile-update', async () => {
    const root = tempDir()
    const stateDir = join(root, 'dependencies')
    const remoteDir = join(root, 'remote-agents')
    configureCluster(remoteDir)
    const schedule = new FakeSchedule()
    const placement = new FakePlacement(schedule)
    const fake = createFakeContext({
      schedule,
      placement,
      workspaceRegistry: registryOf(defaultRepos),
    })
    let frequency = 'weekly'
    const config = {
      remoteAgentsStateDir: remoteDir,
      get frequency() {
        return { get: () => frequency }
      },
    }
    apply(fake.ctx as never, config, {
      stateDir,
      now: () => FIXED_NOW,
      timeZone: 'UTC',
      git: defaultGit(),
      log: () => undefined,
    })
    const first = await fake.fetchStatus()
    expect(first.body.frequency).toBe('weekly')
    expect(schedule.tasks).toHaveLength(2)
    expect(
      schedule.tasks.every((task) => (task.timing as { kind?: string }).kind === 'weekly'),
    ).toBe(true)

    frequency = 'monthly'
    fake.emit('loader/volatile-update')
    const second = await fake.fetchStatus()
    expect(second.body.frequency).toBe('monthly')
    expect(second.body.nextRunAt).toBe('2027-01-04T09:00:00.000Z')
    expect(readBindings(stateDir).every((binding) => binding.frequency === 'monthly')).toBe(true)
    expect(
      schedule.tasks.every((task) => (task.timing as { kind?: string }).kind === 'rrule'),
    ).toBe(true)
    expect(schedule.tasks).toHaveLength(2)
  })
})

describe('Dependencies disable and removal cleanup', () => {
  function applyWorld(input: {
    readonly entry: LoaderEntryLike
    readonly repos?: readonly TestWorkspace[]
    readonly git?: HostOptions['git']
  }) {
    const root = tempDir()
    const stateDir = join(root, 'dependencies')
    const remoteDir = join(root, 'remote-agents')
    configureCluster(remoteDir)
    const schedule = new FakeSchedule()
    const placement = new FakePlacement(schedule)
    const fake = createFakeContext({
      schedule,
      placement,
      workspaceRegistry: registryOf(input.repos ?? defaultRepos),
      entry: input.entry,
    })
    const config = { remoteAgentsStateDir: remoteDir }
    apply(fake.ctx as never, config, {
      stateDir,
      now: () => FIXED_NOW,
      timeZone: 'UTC',
      git: input.git ?? defaultGit(),
      log: () => undefined,
    })
    return { root, stateDir, remoteDir, schedule, placement, fake }
  }

  it('classifies disposal kinds', () => {
    expect(classifyDisposal(loaderEntry({ registered: true, disabled: false }))).toBe('replacement')
    expect(classifyDisposal(loaderEntry({ registered: true, disabled: true }))).toBe('row-disabled')
    expect(classifyDisposal(loaderEntry({ registered: false }))).toBe('bundle-removed')
    expect(classifyDisposal(loaderEntry({ rootUid: null }))).toBe('shutdown')
    expect(classifyDisposal(undefined)).toBe('unknown')
  })

  it('pauses owned tasks on row disable and unregisters Host tools', async () => {
    const world = applyWorld({ entry: loaderEntry({ registered: true, disabled: true }) })
    await world.fake.fetchStatus()
    expect(world.schedule.tasks).toHaveLength(2)
    const userTask = await world.schedule.create({
      title: 'User task',
      prompt: 'Do user work',
      timing: buildTiming('weekly', 'UTC', '2027-01-04T09:00:00.000Z'),
      target: { kind: 'new_once' },
    })
    expect([...world.fake.tools.keys()].sort()).toEqual([
      'dependencies_admit',
      'dependencies_finish',
      'dependencies_incidents',
    ])

    await world.fake.dispose()

    expect(
      world.schedule.tasks.every((task) => task.status === 'paused' || task.id === userTask.id),
    ).toBe(true)
    expect(world.schedule.task(userTask.id)?.status).toBe('active')
    expect(readBindings(world.stateDir)).toHaveLength(2)
    expect(world.placement.leaderOnly.size).toBe(2)
    expect(world.fake.tools.size).toBe(0)
    expect(world.fake.routes).toHaveLength(0)
  })

  it('removes owned tasks and marks on bundle removal without touching user tasks or repository files', async () => {
    const root = tempDir()
    const repoDir = join(root, 'repos', 'repo-a')
    mkdirSync(repoDir, { recursive: true })
    const marker = join(repoDir, 'keep.txt')
    writeFileSync(marker, 'keep me\n', 'utf8')
    const world = applyWorld({
      entry: loaderEntry({ registered: false }),
      repos: [{ id: 'ws-a', title: 'Repo A', path: repoDir }],
      git: fakeGit({ [repoDir]: { git: true, remote: 'https://github.com/Org/RepoA.git' } }),
    })
    await world.fake.fetchStatus()
    expect(world.schedule.tasks).toHaveLength(1)
    const owned = world.schedule.tasks[0]
    const userTask = await world.schedule.create({
      title: 'User task',
      prompt: 'Do user work',
      timing: buildTiming('weekly', 'UTC', '2027-01-04T09:00:00.000Z'),
      target: { kind: 'new_once' },
    })

    await world.fake.dispose()

    expect(world.schedule.tasks.map((task) => task.id)).toEqual([userTask.id])
    expect(world.schedule.task(userTask.id)?.status).toBe('active')
    expect(world.placement.leaderOnly.size).toBe(0)
    expect(world.placement.clearCalls).toContain(owned?.id)
    expect(readBindings(world.stateDir)).toEqual([])
    expect(existsSync(marker)).toBe(true)
    expect(readJournal(world.stateDir).hostStartedAt).toBe('2026-12-30T10:00:00.000Z')
    expect(world.fake.tools.size).toBe(0)
  })

  it.each([
    ['replacement', loaderEntry({ registered: true, disabled: false })],
    ['shutdown', loaderEntry({ rootUid: null })],
  ] as const)('does not touch tasks on %s disposal', async (_kind, entry) => {
    const world = applyWorld({ entry })
    await world.fake.fetchStatus()
    const taskIds = world.schedule.tasks.map((task) => task.id).sort()
    await world.fake.dispose()
    expect(world.schedule.tasks.map((task) => task.id).sort()).toEqual(taskIds)
    expect(world.schedule.tasks.every((task) => task.status === 'active')).toBe(true)
    expect(readBindings(world.stateDir)).toHaveLength(2)
    expect(world.placement.leaderOnly.size).toBe(2)
    expect(world.fake.tools.size).toBe(0)
  })
})
