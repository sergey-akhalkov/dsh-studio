import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../../src/host/index.ts'
import { bootstrapPrompt, maintenancePrompt } from '../../src/host/prompts.ts'
import { canonicalRepositoryId } from '../../src/host/repositories.ts'
import {
  createDependenciesHost,
  type DependenciesRuntime,
  type HostOptions,
  occurrenceGoalObjective,
} from '../../src/host/runtime.ts'
import { emptyJournal, readBindings, readJournal, writeJournal } from '../../src/host/state.ts'
import { createDependenciesTools } from '../../src/host/tools.ts'
import {
  cleanupTemp,
  configureCluster,
  corruptClusterStatus,
  createFakeContext,
  FakePlacement,
  FakeSchedule,
  fakeGit,
  registryOf,
  removeCluster,
  type TestWorkspace,
  tempDir,
} from './fakes.ts'

const winPath = (drive: string, tail: string): string => drive + ':' + tail

afterEach(cleanupTemp)

const REPO_A = canonicalRepositoryId('github.com/org/repoa')
const START = Date.parse('2026-12-28T08:00:00.000Z')
const ANCHOR = '2026-12-28T09:00:00.000Z'
const IN_WINDOW = Date.parse('2026-12-28T09:05:00.000Z')
const LATE = Date.parse('2026-12-28T09:16:00.000Z')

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
  readonly fake: ReturnType<typeof createFakeContext>
  readonly config: Record<string, unknown>
  readonly options: HostOptions
  now: number
  host: DependenciesRuntime
}

function makeWorld(
  input: {
    readonly root?: string
    readonly configured?: 'cluster' | 'removed' | 'unknown'
    readonly withPlacement?: boolean
    readonly config?: Record<string, unknown>
    readonly stateDir?: string
    readonly now?: number
    readonly repos?: readonly TestWorkspace[]
    readonly sharedRemoteDir?: string
    readonly hostProcessId?: string
  } = {},
): World {
  const root = input.root ?? tempDir()
  const stateDir = input.stateDir ?? join(root, 'dependencies')
  const remoteDir = input.sharedRemoteDir ?? join(root, 'remote-agents')
  if (input.configured === 'cluster' && input.sharedRemoteDir === undefined) {
    configureCluster(remoteDir)
  }
  if (input.configured === 'removed') removeCluster(remoteDir, { removalId: 'removal-1' })
  if (input.configured === 'unknown') corruptClusterStatus(remoteDir)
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
  const world = {
    root,
    stateDir,
    remoteDir,
    schedule,
    placement,
    fake,
    config,
    now: input.now ?? START,
  } as World
  const options: HostOptions = {
    stateDir,
    now: () => world.now,
    timeZone: 'UTC',
    git: git(),
    log: () => undefined,
    ...(input.hostProcessId === undefined ? {} : { hostProcessId: input.hostProcessId }),
  }
  ;(world as { options: HostOptions }).options = options
  ;(world as { host: DependenciesRuntime }).host = createDependenciesHost(
    fake.ctx,
    world.config,
    options,
  )
  return world
}

function toolOf(host: DependenciesRuntime, name: string) {
  const definition = createDependenciesTools(host).find((tool) => tool.name === name)
  if (definition === undefined) throw new Error(`missing tool ${name}`)
  return definition
}

function execFor(sessionId?: string) {
  return (
    sessionId === undefined
      ? { signal: new AbortController().signal }
      : { agent: { session: { id: sessionId } }, signal: new AbortController().signal }
  ) as never
}

function expectNoInstructions(result: unknown): void {
  const record = result as Record<string, unknown>
  expect(record.admitted).toBe(false)
  expect(record.instructions).toBeUndefined()
  const text = JSON.stringify(result)
  expect(text).not.toContain('Dependencies maintenance')
  expect(text).not.toContain('dependencies_finish')
}

async function admitReadyWorld(
  world: World,
  sessionId = 'sess-1',
): Promise<{
  readonly taskId: string
  readonly result: Record<string, unknown>
}> {
  await world.host.start()
  const binding = readBindings(world.stateDir)[0]
  if (binding === undefined) throw new Error('binding was not created')
  world.schedule.deliver(binding.taskId, {
    scheduledAt: ANCHOR,
    targetSessionId: sessionId,
    messageId: 'msg-1',
  })
  world.now = IN_WINDOW
  const result = (await world.host.admit(sessionId)) as unknown as Record<string, unknown>
  return { taskId: binding.taskId, result }
}

describe('Dependencies tool definitions and bootstrap prompt', () => {
  it('registers admit, finish, and incidents tool schemas with JSON output', () => {
    const world = makeWorld()
    const tools = createDependenciesTools(world.host)
    expect(tools.map((tool) => tool.name)).toEqual([
      'dependencies_admit',
      'dependencies_finish',
      'dependencies_incidents',
    ])
    const admit = tools[0] as (typeof tools)[number]
    expect(admit.parameters).toEqual({
      type: 'object',
      properties: {},
      additionalProperties: false,
    })
    const finish = tools[1] as (typeof tools)[number]
    expect(finish.parameters).toMatchObject({
      type: 'object',
      additionalProperties: false,
    })
    const finishProperties = (finish.parameters as { properties?: Record<string, unknown> })
      .properties
    expect(Object.keys(finishProperties ?? {}).sort()).toEqual([
      'blocker',
      'links',
      'outcome',
      'summary',
    ])
    expect((finishProperties?.outcome as { enum?: unknown } | undefined)?.enum).toEqual([
      'completed',
      'failed',
      'blocked',
      'skipped',
    ])
    expect(finishProperties?.links).toMatchObject({ type: 'array', items: { type: 'string' } })
    const incidents = tools[2] as (typeof tools)[number]
    const incidentProperties = (incidents.parameters as { properties?: Record<string, unknown> })
      .properties
    expect(Object.keys(incidentProperties ?? {}).sort()).toEqual([
      'action',
      'incidentKey',
      'note',
      'occurrenceKey',
      'outcome',
      'url',
    ])
    expect((incidentProperties?.action as { enum?: unknown } | undefined)?.enum).toEqual([
      'list',
      'instructions',
      'confirm',
      'record',
      'dismiss',
    ])
    for (const tool of tools) {
      expect(tool.output.render({}, { ok: true, value: 1 })).toEqual([
        { type: 'text', text: JSON.stringify({ ok: true, value: 1 }, null, 2) },
      ])
    }
  })

  it('keeps owned task prompts bootstrap-only', async () => {
    const world = makeWorld()
    await world.host.start()
    const task = world.schedule.tasks[0]
    expect(task?.prompt).toBe(bootstrapPrompt())
    expect(task?.prompt).toContain('dependencies_admit')
    expect(task?.prompt).not.toContain('Dependencies maintenance')
    expect(task?.prompt).not.toContain('dependencies_finish')
  })
})

describe('dependencies_admit', () => {
  it('admits a valid in-window delivery, ignores model-supplied occurrence values, and records started before instructions', async () => {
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
    const admit = toolOf(world.host, 'dependencies_admit')
    const result = (await admit.execute(
      {
        occurrenceKey: 'fake|2000-01-01T00:00:00.000Z',
        scheduledAt: '2000-01-01T00:00:00.000Z',
        repository: 'Evil repo',
      },
      execFor('sess-1'),
    )) as Record<string, unknown>

    expect(result.admitted).toBe(true)
    expect(result.occurrenceKey).toBe(`${REPO_A}|${ANCHOR}`)
    expect(result.repository).toBe('Repo A')
    expect(result.scheduledAt).toBe(ANCHOR)
    expect(result.instructions).toBe(maintenancePrompt())
    expect(String(result.instructions)).toContain('dependencies_finish')

    const journal = readJournal(world.stateDir)
    const occurrence = journal.occurrences[`${REPO_A}|${ANCHOR}`]
    expect(occurrence).toMatchObject({
      occurrenceKey: `${REPO_A}|${ANCHOR}`,
      repoId: REPO_A,
      repository: 'Repo A',
      scheduledAt: ANCHOR,
      scheduleRevision: binding.scheduleRevision,
      state: 'started',
      startedAt: new Date(IN_WINDOW).toISOString(),
      sessionId: 'sess-1',
      messageId: 'msg-1',
      updatedAt: new Date(IN_WINDOW).toISOString(),
    })
    expect(occurrence?.scheduleRevision).toBe(binding.scheduleRevision)
    expect(String(occurrence?.scheduleRevision).length).toBeGreaterThan(0)
  })

  it('admits at the exact end of the 15-minute window and refuses after it', async () => {
    const boundary = makeWorld()
    await boundary.host.start()
    const binding = readBindings(boundary.stateDir)[0]
    if (binding === undefined) throw new Error('missing binding')
    boundary.schedule.deliver(binding.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-1',
    })
    boundary.now = Date.parse('2026-12-28T09:15:00.000Z')
    const ok = (await boundary.host.admit('sess-1')) as Record<string, unknown>
    expect(ok.admitted).toBe(true)

    const late = makeWorld()
    await late.host.start()
    const lateBinding = readBindings(late.stateDir)[0]
    if (lateBinding === undefined) throw new Error('missing binding')
    late.schedule.deliver(lateBinding.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-1',
    })
    const restarted = createDependenciesHost(late.fake.ctx, late.config, late.options)
    late.now = LATE
    const refused = (await restarted.admit('sess-1')) as Record<string, unknown>
    expectNoInstructions(refused)
    expect(refused.reason).toBe('late-delivery')
    const occurrence = readJournal(late.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]
    expect(occurrence).toMatchObject({
      state: 'skipped',
      reason: 'late-delivery',
      repoId: REPO_A,
      repository: 'Repo A',
      scheduledAt: ANCHOR,
    })
    expect(readJournal(late.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]?.startedAt).toBeUndefined()
  })

  it('admits a manual Run now as a separate occurrence without consuming the schedule', async () => {
    const world = makeWorld()
    await world.host.start()
    const binding = readBindings(world.stateDir)[0]
    if (binding === undefined) throw new Error('missing binding')
    const manualAt = new Date(IN_WINDOW).toISOString()
    world.schedule.deliver(binding.taskId, {
      scheduledAt: manualAt,
      deliveredAt: manualAt,
      targetSessionId: 'sess-1',
      messageId: 'manual-1',
    })
    world.now = IN_WINDOW
    const result = (await world.host.admit('sess-1')) as Record<string, unknown>
    expect(result.admitted).toBe(true)
    expect(result.manual).toBe(true)
    expect(result.occurrenceKey).toBe(`${REPO_A}|manual|${manualAt}`)
    expect(result.instructions).toBe(maintenancePrompt())
    const journal = readJournal(world.stateDir)
    expect(journal.occurrences[`${REPO_A}|manual|${manualAt}`]).toMatchObject({
      state: 'started',
      trigger: 'manual',
      scheduledAt: manualAt,
      repoId: REPO_A,
      repository: 'Repo A',
      sessionId: 'sess-1',
      messageId: 'manual-1',
    })
    expect(journal.occurrences[`${REPO_A}|${ANCHOR}`]).toBeUndefined()
    expect(journal.escalations).toEqual({})

    const replay = (await world.host.admit('sess-1')) as Record<string, unknown>
    expectNoInstructions(replay)
    expect(replay.reason).toBe('already-recorded')

    world.schedule.deliver(binding.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-2',
      messageId: 'scheduled-1',
    })
    const scheduled = (await world.host.admit('sess-2')) as Record<string, unknown>
    expect(scheduled.admitted).toBe(true)
    expect(scheduled.occurrenceKey).toBe(`${REPO_A}|${ANCHOR}`)
    expect(scheduled.manual).toBeUndefined()
    expect(scheduled.instructions).toBe(maintenancePrompt())
  })

  it('refuses unidentifiable deliveries: missing session, no history, history errors, and ambiguity', async () => {
    const world = makeWorld()
    await world.host.start()
    const binding = readBindings(world.stateDir)[0]
    if (binding === undefined) throw new Error('missing binding')
    world.now = IN_WINDOW

    const noSession = (await toolOf(world.host, 'dependencies_admit').execute(
      {},
      execFor(),
    )) as Record<string, unknown>
    expectNoInstructions(noSession)
    expect(noSession.reason).toBe('session-unavailable')

    const noDelivery = (await world.host.admit('other-session')) as Record<string, unknown>
    expectNoInstructions(noDelivery)
    expect(noDelivery.reason).toBe('no-delivery')

    world.schedule.historyError = new Error('history failed')
    const historyError = (await world.host.admit('sess-1')) as Record<string, unknown>
    expectNoInstructions(historyError)
    expect(historyError.reason).toBe('schedule-history-unavailable')
    world.schedule.historyError = undefined

    world.schedule.deliver(binding.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-1',
      messageId: 'msg-1',
    })
    world.schedule.deliver(binding.taskId, {
      scheduledAt: '2026-12-21T09:00:00.000Z',
      targetSessionId: 'sess-1',
      messageId: 'msg-0',
    })
    const ambiguous = (await world.host.admit('sess-1')) as Record<string, unknown>
    expectNoInstructions(ambiguous)
    expect(ambiguous.reason).toBe('ambiguous-delivery')

    const missingHistory = makeWorld()
    await missingHistory.host.start()
    const missingBinding = readBindings(missingHistory.stateDir)[0]
    if (missingBinding === undefined) throw new Error('missing binding')
    ;(missingHistory.schedule as { history?: unknown }).history = undefined
    missingHistory.schedule.deliver(missingBinding.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-1',
    })
    const unavailable = (await missingHistory.host.admit('sess-1')) as Record<string, unknown>
    expectNoInstructions(unavailable)
    expect(unavailable.reason).toBe('schedule-history-unavailable')
    expect(readJournal(missingHistory.stateDir).occurrences).toEqual({})
  })

  it('refuses replayed admissions and occurrences that already have an escalation', async () => {
    const world = makeWorld()
    const { result } = await admitReadyWorld(world)
    expect(result.admitted).toBe(true)
    const replay = (await world.host.admit('sess-1')) as Record<string, unknown>
    expectNoInstructions(replay)
    expect(replay.reason).toBe('already-recorded')
    const journal = readJournal(world.stateDir)
    expect(Object.keys(journal.occurrences)).toHaveLength(1)
    expect(journal.occurrences[`${REPO_A}|${ANCHOR}`]?.state).toBe('started')

    const escalated = makeWorld()
    await escalated.host.start()
    const binding = readBindings(escalated.stateDir)[0]
    if (binding === undefined) throw new Error('missing binding')
    const key = `${REPO_A}|${ANCHOR}`
    writeJournal(escalated.stateDir, {
      ...emptyJournal(),
      hostStartedAt: readJournal(escalated.stateDir).hostStartedAt,
      escalations: {
        [key]: {
          key,
          occurrenceKey: key,
          occurrenceAt: ANCHOR,
          repository: 'Repo A',
          repoId: REPO_A,
          cause: 'not-started',
          status: 'pending',
          url: null,
          createdAt: new Date(IN_WINDOW).toISOString(),
          updatedAt: new Date(IN_WINDOW).toISOString(),
        },
      },
    })
    escalated.schedule.deliver(binding.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-1',
    })
    escalated.now = IN_WINDOW
    const blockedByEscalation = (await escalated.host.admit('sess-1')) as Record<string, unknown>
    expectNoInstructions(blockedByEscalation)
    expect(blockedByEscalation.reason).toBe('already-recorded')
    expect(readJournal(escalated.stateDir).occurrences[key]?.state).toBeUndefined()
  })

  it('requires an active leader, leader-only mark, and placement service in a configured cluster', async () => {
    const world = makeWorld({ configured: 'cluster' })
    await world.host.start()
    const binding = readBindings(world.stateDir)[0]
    if (binding === undefined) throw new Error('missing binding')
    const placement = world.placement
    if (placement === undefined) throw new Error('missing placement')
    world.schedule.deliver(binding.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-1',
    })
    world.now = IN_WINDOW

    placement.snapshot = { ...placement.snapshot, activeLeader: false }
    const follower = (await world.host.admit('sess-1')) as Record<string, unknown>
    expectNoInstructions(follower)
    expect(follower.reason).toBe('not-leader')
    expect(readJournal(world.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]).toBeUndefined()

    placement.snapshot = { ...placement.snapshot, activeLeader: true }
    placement.leaderOnly.delete(binding.taskId)
    const unmarked = (await world.host.admit('sess-1')) as Record<string, unknown>
    expectNoInstructions(unmarked)
    expect(unmarked.reason).toBe('not-leader')

    placement.leaderOnly.add(binding.taskId)
    const admitted = (await world.host.admit('sess-1')) as Record<string, unknown>
    expect(admitted.admitted).toBe(true)
    expect(readJournal(world.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]?.state).toBe('started')
  })

  it('refuses blocked placement modes and allows confirmed standalone mode', async () => {
    const blockedCases: Array<(world: World) => void> = [
      (world) => {
        configureCluster(world.remoteDir)
        world.fake.setService('automationPlacement', undefined)
      },
      (world) => corruptClusterStatus(world.remoteDir),
      (world) => removeCluster(world.remoteDir, { removalId: 'removal-1' }),
    ]
    for (const prepare of blockedCases) {
      const world = makeWorld()
      await world.host.start()
      const binding = readBindings(world.stateDir)[0]
      if (binding === undefined) throw new Error('missing binding')
      prepare(world)
      world.schedule.deliver(binding.taskId, {
        scheduledAt: ANCHOR,
        targetSessionId: 'sess-1',
      })
      world.now = IN_WINDOW
      const refused = (await world.host.admit('sess-1')) as Record<string, unknown>
      expectNoInstructions(refused)
      expect(refused.reason).toBe('placement-blocked')
      expect(readJournal(world.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]).toBeUndefined()
    }

    const confirmed = makeWorld()
    await confirmed.host.start()
    const confirmedBinding = readBindings(confirmed.stateDir)[0]
    if (confirmedBinding === undefined) throw new Error('missing binding')
    removeCluster(confirmed.remoteDir, { removalId: 'removal-1' })
    confirmed.config.standaloneConfirmedFor = 'removal-1'
    confirmed.schedule.deliver(confirmedBinding.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-1',
    })
    confirmed.now = IN_WINDOW
    const allowed = (await confirmed.host.admit('sess-1')) as Record<string, unknown>
    expect(allowed.admitted).toBe(true)
    expect(readJournal(confirmed.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]?.state).toBe(
      'started',
    )
  })
})

describe('dependencies_finish and interrupted sessions', () => {
  it('records completed outcomes with filtered links and is idempotent', async () => {
    const world = makeWorld()
    await admitReadyWorld(world)
    const finish = toolOf(world.host, 'dependencies_finish')
    const result = (await finish.execute(
      {
        outcome: 'completed',
        summary: 'Done',
        links: ['https://forge.example/pr/1', 42, null],
        blocker: 'none',
      },
      execFor('sess-1'),
    )) as Record<string, unknown>
    expect(result).toMatchObject({
      recorded: true,
      occurrenceKey: `${REPO_A}|${ANCHOR}`,
      outcome: 'completed',
    })
    const occurrence = readJournal(world.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]
    expect(occurrence).toMatchObject({
      state: 'completed',
      summary: 'Done',
      links: ['https://forge.example/pr/1'],
      blocker: 'none',
      startedAt: new Date(IN_WINDOW).toISOString(),
      finishedAt: new Date(IN_WINDOW).toISOString(),
    })

    const repeat = (await finish.execute(
      { outcome: 'failed', summary: 'Changed' },
      execFor('sess-1'),
    )) as Record<string, unknown>
    expect(repeat).toMatchObject({ recorded: false, reason: 'already-finished' })
    expect(readJournal(world.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]?.state).toBe('completed')
  })

  it('records failed, blocked, and skipped outcomes and validates inputs', async () => {
    for (const outcome of ['failed', 'blocked', 'skipped'] as const) {
      const world = makeWorld()
      await admitReadyWorld(world)
      const result = (await world.host.finish('sess-1', {
        outcome,
        blocker: outcome === 'blocked' ? 'missing credentials' : undefined,
      })) as Record<string, unknown>
      expect(result.recorded).toBe(true)
      const occurrence = readJournal(world.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]
      expect(occurrence?.state).toBe(outcome)
      if (outcome === 'blocked') expect(occurrence?.blocker).toBe('missing credentials')
    }
    const invalidWorld = makeWorld()
    await admitReadyWorld(invalidWorld)
    const invalid = (await invalidWorld.host.finish('sess-1', {
      outcome: 'bogus',
    })) as Record<string, unknown>
    expect(invalid).toMatchObject({ recorded: false, reason: 'invalid-outcome' })
    expect(readJournal(invalidWorld.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]?.state).toBe(
      'started',
    )
  })

  it('never lets another session finish or alter a started occurrence', async () => {
    const world = makeWorld()
    await admitReadyWorld(world)
    const other = (await world.host.finish('sess-other', { outcome: 'completed' })) as Record<
      string,
      unknown
    >
    expect(other).toMatchObject({ recorded: false, reason: 'no-started-occurrence' })
    const occurrence = readJournal(world.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]
    expect(occurrence).toMatchObject({
      state: 'started',
      sessionId: 'sess-1',
    })
    expect(occurrence?.finishedAt).toBeUndefined()
  })

  it('records outcome unknown with reason interrupted when a session ends after admission', async () => {
    const world = makeWorld()
    await admitReadyWorld(world)
    world.now = IN_WINDOW + 60_000
    await world.host.sessionEnded('sess-1')
    const occurrence = readJournal(world.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]
    expect(occurrence).toMatchObject({
      state: 'unknown',
      reason: 'interrupted',
      sessionId: 'sess-1',
    })
    const startedAt = occurrence?.startedAt

    world.now = IN_WINDOW + 120_000
    await world.host.sessionEnded('sess-1')
    expect(readJournal(world.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]?.startedAt).toBe(
      startedAt,
    )
    const finish = (await world.host.finish('sess-1', { outcome: 'completed' })) as Record<
      string,
      unknown
    >
    expect(finish.recorded).toBe(false)
    const replay = (await world.host.admit('sess-1')) as Record<string, unknown>
    expectNoInstructions(replay)
    expect(replay.reason).toBe('already-recorded')
  })

  it('handles session/event turn/end through the applied Host and removes tools on disposal', async () => {
    const root = tempDir()
    const stateDir = join(root, 'dependencies')
    const remoteDir = join(root, 'remote-agents')
    const schedule = new FakeSchedule()
    const placement = new FakePlacement(schedule)
    const fake = createFakeContext({
      schedule,
      placement,
      workspaceRegistry: registryOf(repos),
    })
    const world = { now: START }
    apply(
      fake.ctx as never,
      { remoteAgentsStateDir: remoteDir },
      {
        stateDir,
        now: () => world.now,
        timeZone: 'UTC',
        git: git(),
        log: () => undefined,
      },
    )
    await fake.fetchStatus()
    const binding = readBindings(stateDir)[0]
    if (binding === undefined) throw new Error('missing binding')
    schedule.deliver(binding.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-1',
      messageId: 'msg-1',
    })
    world.now = IN_WINDOW
    const admitted = (await fake.callTool('dependencies_admit', {}, 'sess-1')) as Record<
      string,
      unknown
    >
    expect(admitted.admitted).toBe(true)
    expect([...fake.tools.keys()].sort()).toEqual([
      'dependencies_admit',
      'dependencies_finish',
      'dependencies_incidents',
    ])
    world.now = IN_WINDOW + 60_000
    fake.emit('session/event', { id: 'sess-1' }, { type: 'turn/end' })
    await fake.fetchStatus()
    expect(readJournal(stateDir).occurrences[`${REPO_A}|${ANCHOR}`]).toMatchObject({
      state: 'unknown',
      reason: 'interrupted',
    })
    await fake.dispose()
    expect(fake.tools.size).toBe(0)
  })
})

function installGoalServices(
  world: World,
  options: {
    readonly failCreate?: boolean
    readonly persistedOnly?: boolean
    readonly continuationThrows?: boolean
    readonly missingContinuation?: boolean
  } = {},
) {
  const agents = new Map<string, Record<string, unknown>>()
  const goals = new Map<object, Record<string, unknown>>()
  const events = new Map<string, unknown[]>()
  const created: Array<{ agent: unknown; objective: string }> = []
  let createAttempts = 0
  const continuation = {
    present: true,
    recoverable: true,
    waitingUser: false,
    reason: 'active',
  }
  const goalService = {
    get: (agent: unknown) => goals.get(agent as object),
    create: (agent: unknown, request: { objective: string }) => {
      createAttempts += 1
      if (options.failCreate === true) throw new Error('goal create failed')
      const goal = {
        id: `goal-${String(created.length + 1)}`,
        revision: 1,
        objective: request.objective,
        phase: 'active',
        activation: 'armed',
        roundsStarted: 0,
        createdAt: 0,
        updatedAt: 0,
        maxGoalRounds: 1_000_000,
      }
      goals.set(agent as object, goal)
      created.push({ agent, objective: request.objective })
      return goal
    },
  }
  const ensureAgent = (id: string) => {
    let agent = agents.get(id)
    if (agent === undefined) {
      agent = { id, session: { id } }
      agents.set(id, agent)
    }
    return agent
  }
  world.fake.setService('agents', {
    get: (id: string) => (options.persistedOnly === true ? undefined : agents.get(id)),
  })
  world.fake.setService('goals', goalService)
  const classify = (input: readonly unknown[]) => {
    let goal: { objective?: string; phase?: string; blockedCode?: string } | undefined
    let ownerStopped = false
    let ownerPaused = false
    let technicalPause = false
    let round: { goalId?: string; revision?: number } | undefined
    let technicalRound: { goalId?: string; revision?: number } | undefined
    let revision: number | undefined
    for (const raw of input) {
      if (typeof raw !== 'object' || raw === null) continue
      const event = raw as { type?: unknown; data?: Record<string, unknown> }
      const data = event.data ?? {}
      if (event.type === 'turn/start') {
        round = undefined
      } else if (event.type === 'user/message') {
        const source = data.source as
          | { kind?: string; goalId?: string; revision?: number }
          | undefined
        if (source?.kind === 'goal')
          round = { ...(source.goalId ? { goalId: source.goalId } : {}), revision: source.revision }
      } else if (event.type === 'goal/change') {
        const operation = data.operation
        const g = data.goal as
          | {
              id?: string
              revision?: number
              objective?: string
              phase?: string
              blockedReason?: { code?: string }
            }
          | undefined
        if (operation === 'clear') {
          goal = undefined
        } else if (g !== undefined) {
          const previous = { revision }
          goal = {
            ...(g.objective === undefined ? {} : { objective: g.objective }),
            ...(g.phase === undefined ? {} : { phase: g.phase }),
            ...(g.blockedReason?.code === undefined ? {} : { blockedCode: g.blockedReason.code }),
          }
          revision = g.revision ?? revision
          if (operation === 'create' || operation === 'resume') {
            ownerStopped = false
            ownerPaused = false
            technicalPause = false
            round = undefined
            technicalRound = undefined
          } else if (operation === 'pause') {
            const match =
              technicalRound?.goalId !== undefined &&
              technicalRound.goalId === g.id &&
              technicalRound.revision === previous.revision
            if (ownerStopped) technicalPause = false
            else if (match) technicalPause = true
            else ownerPaused = true
            technicalRound = undefined
          } else if (operation === 'block' && g.phase === 'blocked') {
            // blocked state already captured from snapshot
          }
        }
      } else if (event.type === 'turn/end') {
        const reason = data.reason as { kind?: string; reason?: { kind?: string } } | undefined
        if (reason?.kind === 'completed') round = undefined
        else if (reason?.kind === 'aborted' && reason.reason?.kind === 'user') {
          ownerStopped = true
          ownerPaused = false
          technicalPause = false
          round = undefined
          technicalRound = undefined
        } else if (reason?.kind === 'aborted' && reason.reason?.kind === 'disposed') {
          round = undefined
        } else {
          if (
            round?.goalId !== undefined &&
            round.revision !== undefined &&
            round.revision === revision
          )
            technicalRound = round
          round = undefined
        }
      }
    }
    if (goal === undefined) return { present: false, recoverable: false }
    const recoverable =
      ownerStopped || ownerPaused
        ? false
        : goal.phase === 'active'
          ? true
          : goal.phase === 'paused'
            ? technicalPause
            : goal.phase === 'blocked'
              ? goal.blockedCode !== 'round-limit'
              : false
    return {
      present: true,
      recoverable,
      ...(goal.objective === undefined ? {} : { objective: goal.objective }),
    }
  }
  world.fake.setService('goalLoop', {
    ...(options.missingContinuation === true
      ? {}
      : {
          continuation: async () => {
            if (options.continuationThrows === true) throw new Error('continuation unavailable')
            return { ...continuation }
          },
        }),
    classify,
  })
  world.fake.setService('sessionQuery', {
    observeSession: async (id: string) => ({
      events: events.get(id) ?? [],
      [Symbol.dispose]: () => undefined,
    }),
  })
  return {
    agents,
    goals,
    events,
    created,
    continuation,
    ensureAgent,
    createAttempts: () => createAttempts,
  }
}

describe('automation task goals', () => {
  it('creates one occurrence goal after successful admission and none on refusal or failure', async () => {
    const world = makeWorld()
    const services = installGoalServices(world)
    services.ensureAgent('sess-1')
    await admitReadyWorld(world)
    const expected = occurrenceGoalObjective({
      occurrenceKey: `${REPO_A}|${ANCHOR}`,
      repository: 'Repo A',
      scheduledAt: ANCHOR,
    })
    expect(services.created).toHaveLength(1)
    expect(services.created[0]?.objective).toBe(expected)
    expect(expected).toContain('dependencies_finish')

    const refused = makeWorld()
    const refusedServices = installGoalServices(refused)
    await refused.host.start()
    refused.now = IN_WINDOW
    const refusal = (await refused.host.admit('sess-1')) as Record<string, unknown>
    expect(refusal.admitted).toBe(false)
    expect(refusedServices.created).toEqual([])

    const failed = makeWorld()
    const failedServices = installGoalServices(failed, { failCreate: true })
    failedServices.ensureAgent('sess-1')
    const failedLogs: string[] = []
    ;(failed as { options: HostOptions }).options.log = (line) => failedLogs.push(line)
    await failed.host.start()
    const binding = readBindings(failed.stateDir)[0]
    if (binding === undefined) throw new Error('binding missing')
    failed.schedule.deliver(binding.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-1',
      messageId: 'msg-1',
    })
    failed.now = IN_WINDOW
    const admitted = (await failed.host.admit('sess-1')) as Record<string, unknown>
    expect(admitted.admitted).toBe(true)
    expect(JSON.stringify(admitted)).toContain('Dependencies maintenance')
    expect(failedServices.createAttempts()).toBe(1)
    expect(failedLogs.some((line) => line.includes('could not create occurrence goal'))).toBe(true)
  })

  it('logs goal lookup failures and never reports admission skips as finish evidence', async () => {
    for (const failure of ['missing-goals', 'missing-agent', 'throwing-agent'] as const) {
      const world = makeWorld()
      const services = installGoalServices(world)
      const logs: string[] = []
      ;(world as { options: HostOptions }).options.log = (line) => logs.push(line)
      if (failure === 'missing-goals') {
        world.fake.setService('goals', undefined)
      } else if (failure === 'missing-agent') {
        services.ensureAgent('sess-1')
        world.fake.setService('agents', { get: () => undefined })
      } else {
        services.ensureAgent('sess-1')
        world.fake.setService('agents', {
          get: () => {
            throw new Error('agent registry down')
          },
        })
      }
      await admitReadyWorld(world)
      expect(logs.some((line) => line.includes('could not create occurrence goal'))).toBe(true)
    }

    for (const timing of ['late', 'early'] as const) {
      const world = makeWorld()
      await world.host.start()
      const binding = readBindings(world.stateDir)[0]
      if (binding === undefined) throw new Error('binding missing')
      world.schedule.deliver(binding.taskId, {
        scheduledAt: ANCHOR,
        targetSessionId: 'sess-1',
        messageId: 'msg-1',
      })
      world.now = timing === 'late' ? LATE : Date.parse(ANCHOR) - 60_000
      const refused = (await world.host.admit('sess-1')) as Record<string, unknown>
      expect(refused.admitted).toBe(false)
      const finish = (await world.host.finish('sess-1', { outcome: 'completed' })) as Record<
        string,
        unknown
      >
      expect(finish).toMatchObject({ recorded: false, reason: 'no-started-occurrence' })
      expect(finish.outcome).toBeUndefined()
    }
  })

  it('leaves foreign or owner-controlled goals untouched and ships the deferred marker', async () => {
    const foreignStates = [
      { phase: 'active', activation: 'armed', blockedReason: undefined },
      { phase: 'paused', activation: 'disarmed', blockedReason: undefined },
      {
        phase: 'blocked',
        activation: 'disarmed',
        blockedReason: { code: 'queue-failed', message: 'retry' },
      },
      {
        phase: 'blocked',
        activation: 'disarmed',
        blockedReason: { code: 'validated-stop', message: 'Waiting for you: login' },
      },
    ] as const
    let world: World | undefined
    for (const state of foreignStates) {
      world = makeWorld()
      const services = installGoalServices(world)
      const agent = services.ensureAgent('sess-1')
      const foreign = {
        id: 'foreign',
        revision: 3,
        objective: 'Owner task',
        phase: state.phase,
        activation: state.activation,
        ...(state.blockedReason === undefined ? {} : { blockedReason: state.blockedReason }),
      }
      services.goals.set(agent, foreign)
      await admitReadyWorld(world)
      expect(services.created).toEqual([])
      expect(services.goals.get(agent)).toBe(foreign)
      await world.host.sessionEnded('sess-1', { kind: 'completed' })
      expect(readJournal(world.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]?.state).toBe('unknown')
    }
    if (world === undefined) throw new Error('world missing')
    const worldForPrompt = makeWorld()
    await admitReadyWorld(worldForPrompt)
    const servicesForPrompt = installGoalServices(worldForPrompt)
    servicesForPrompt.ensureAgent('sess-1')
    expect(bootstrapPrompt()).toContain('<!-- dsh-studio:goal-deferred -->')
    const task = worldForPrompt.schedule.tasks[0]
    if (task !== undefined) expect(task.prompt).toBe(bootstrapPrompt())
    if (task !== undefined) {
      worldForPrompt.schedule.tasks[0] = { ...task, prompt: 'old bootstrap prompt' }
      await worldForPrompt.host.reconcile()
      expect(worldForPrompt.schedule.tasks[0]?.prompt).toBe(bootstrapPrompt())
    }
  })

  it('keeps a started occurrence through continuable turn ends and records finish once', async () => {
    const world = makeWorld()
    const services = installGoalServices(world)
    services.ensureAgent('sess-1')
    await admitReadyWorld(world)
    await world.host.sessionEnded('sess-1', { kind: 'completed' })
    let occurrence = readJournal(world.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]
    expect(occurrence?.state).toBe('started')

    services.continuation.recoverable = true
    services.continuation.reason = 'validated-stop'
    services.continuation.waitingUser = true
    await world.host.sessionEnded('sess-1', { kind: 'completed' })
    occurrence = readJournal(world.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]
    expect(occurrence?.state).toBe('started')

    const finished = (await world.host.finish('sess-1', {
      outcome: 'completed',
      summary: 'done',
      links: ['https://forge.example/pr/1'],
    })) as Record<string, unknown>
    expect(finished).toMatchObject({
      recorded: true,
      occurrenceKey: `${REPO_A}|${ANCHOR}`,
      outcome: 'completed',
    })
    const replay = (await world.host.finish('sess-1', { outcome: 'failed' })) as Record<
      string,
      unknown
    >
    expect(replay).toMatchObject({
      recorded: false,
      reason: 'already-finished',
      occurrenceKey: `${REPO_A}|${ANCHOR}`,
      outcome: 'completed',
      summary: 'done',
      links: ['https://forge.example/pr/1'],
    })
  })

  it('interrupts on owner Stop, owner pause, terminal goal state, and reports interrupted replay', async () => {
    const ownerStop = makeWorld()
    const ownerServices = installGoalServices(ownerStop)
    ownerServices.ensureAgent('sess-1')
    await admitReadyWorld(ownerStop)
    await ownerStop.host.sessionEnded('sess-1', {
      kind: 'aborted',
      reason: { kind: 'user' },
    })
    expect(readJournal(ownerStop.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]?.state).toBe(
      'unknown',
    )
    const replay = (await ownerStop.host.finish('sess-1', { outcome: 'completed' })) as Record<
      string,
      unknown
    >
    expect(replay).toMatchObject({ recorded: false, reason: 'interrupted' })
    expect(replay.outcome).toBeUndefined()

    const terminal = makeWorld()
    const terminalServices = installGoalServices(terminal)
    terminalServices.ensureAgent('sess-1')
    await admitReadyWorld(terminal)
    terminalServices.continuation.recoverable = false
    terminalServices.continuation.reason = 'terminal'
    await terminal.host.sessionEnded('sess-1', { kind: 'completed' })
    expect(readJournal(terminal.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]?.state).toBe('unknown')

    const goalChanged = makeWorld()
    const changedServices = installGoalServices(goalChanged)
    changedServices.ensureAgent('sess-1')
    await admitReadyWorld(goalChanged)
    await goalChanged.host.goalChanged('sess-1', 'create')
    expect(readJournal(goalChanged.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]?.state).toBe(
      'started',
    )
    changedServices.continuation.recoverable = false
    await goalChanged.host.goalChanged('sess-1', 'pause')
    expect(readJournal(goalChanged.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]?.state).toBe(
      'unknown',
    )

    const reconciled = makeWorld()
    const reconcileServices = installGoalServices(reconciled)
    reconcileServices.ensureAgent('sess-1')
    await admitReadyWorld(reconciled)
    reconcileServices.continuation.recoverable = false
    await reconciled.host.reconcile()
    expect(readJournal(reconciled.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]?.state).toBe(
      'unknown',
    )
  })

  it('recovers a started occurrence across restart only with a recoverable matching goal', async () => {
    const objective = occurrenceGoalObjective({
      occurrenceKey: `${REPO_A}|${ANCHOR}`,
      repository: 'Repo A',
      scheduledAt: ANCHOR,
    })
    const cases: Array<{ readonly events: unknown[]; readonly recovered: boolean }> = [
      {
        events: [
          {
            type: 'goal/change',
            data: { operation: 'create', goal: { id: 'g', objective, phase: 'active' } },
          },
        ],
        recovered: true,
      },
      {
        events: [
          {
            type: 'goal/change',
            data: {
              operation: 'create',
              goal: { id: 'g', revision: 1, objective, phase: 'active' },
            },
          },
          {
            type: 'user/message',
            data: { source: { kind: 'goal', goalId: 'g', revision: 1, round: 1 } },
          },
          {
            type: 'turn/end',
            data: { reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'reset' } } },
          },
          {
            type: 'goal/change',
            data: {
              operation: 'pause',
              goal: { id: 'g', revision: 2, objective, phase: 'paused' },
            },
          },
        ],
        recovered: true,
      },
      {
        events: [
          {
            type: 'goal/change',
            data: {
              operation: 'create',
              goal: {
                id: 'g',
                objective,
                phase: 'blocked',
                blockedReason: { code: 'queue-failed' },
              },
            },
          },
        ],
        recovered: true,
      },
      {
        events: [
          {
            type: 'goal/change',
            data: { operation: 'create', goal: { id: 'g', objective, phase: 'active' } },
          },
          {
            type: 'turn/end',
            data: { reason: { kind: 'aborted', reason: { kind: 'user' } } },
          },
        ],
        recovered: false,
      },
    ]
    for (const item of cases) {
      const first = makeWorld({ hostProcessId: 'old-process' })
      const firstServices = installGoalServices(first)
      firstServices.ensureAgent('sess-1')
      await admitReadyWorld(first)
      const restarted = makeWorld({
        stateDir: first.stateDir,
        hostProcessId: 'new-process',
        now: IN_WINDOW + 60_000,
      })
      const restartServices = installGoalServices(restarted, { persistedOnly: true })
      restartServices.events.set('sess-1', item.events)
      await restarted.host.start()
      const occurrence = readJournal(restarted.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]
      expect(occurrence?.state).toBe(item.recovered ? 'started' : 'unknown')
      if (item.recovered) {
        const finished = (await restarted.host.finish('sess-1', {
          outcome: 'completed',
        })) as Record<string, unknown>
        expect(finished.recorded).toBe(true)
        expect(finished.occurrenceKey).toBe(`${REPO_A}|${ANCHOR}`)
      }
    }
  })

  it('fails closed on owner stop when continuation lookup throws or is unavailable', async () => {
    for (const mode of ['throws', 'missing'] as const) {
      const world = makeWorld()
      const services = installGoalServices(world, {
        continuationThrows: mode === 'throws',
        missingContinuation: mode === 'missing',
      })
      const agent = services.ensureAgent('sess-1')
      await admitReadyWorld(world)
      const occurrence = readJournal(world.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]
      if (occurrence === undefined) throw new Error('occurrence missing')
      const objective = occurrenceGoalObjective(occurrence)
      services.goals.set(agent, {
        id: 'goal-1',
        revision: 1,
        objective,
        phase: 'active',
        activation: 'armed',
      })
      services.events.set('sess-1', [
        {
          type: 'goal/change',
          data: {
            operation: 'create',
            goal: { id: 'goal-1', revision: 1, objective, phase: 'active' },
          },
        },
        {
          type: 'turn/end',
          data: { reason: { kind: 'aborted', reason: { kind: 'user' } } },
        },
      ])
      await world.host.sessionEnded('sess-1', { kind: 'completed' })
      expect(readJournal(world.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]?.state).toBe('unknown')
      const finish = (await world.host.finish('sess-1', { outcome: 'completed' })) as Record<
        string,
        unknown
      >
      expect(finish).toMatchObject({ recorded: false, reason: 'interrupted' })
      expect(finish.outcome).toBeUndefined()
    }
  })
})

describe('cross-PC single-start is best-effort', () => {
  it('records a local start on each PC and shares no journal', async () => {
    const sharedRoot = tempDir()
    const remoteDir = join(sharedRoot, 'remote-agents')
    configureCluster(remoteDir)
    const pc1 = makeWorld({
      root: tempDir(),
      sharedRemoteDir: remoteDir,
      withPlacement: true,
    })
    const pc2 = makeWorld({
      root: tempDir(),
      sharedRemoteDir: remoteDir,
      withPlacement: true,
    })
    await pc1.host.start()
    await pc2.host.start()
    const binding1 = readBindings(pc1.stateDir)[0]
    const binding2 = readBindings(pc2.stateDir)[0]
    if (binding1 === undefined || binding2 === undefined) throw new Error('missing bindings')
    expect(binding1.repoId).toBe(REPO_A)
    expect(binding2.repoId).toBe(REPO_A)
    expect(pc1.schedule).not.toBe(pc2.schedule)
    expect(pc1.stateDir).not.toBe(pc2.stateDir)

    pc1.schedule.deliver(binding1.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-pc1',
      messageId: 'msg-pc1',
    })
    pc2.schedule.deliver(binding2.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-pc2',
      messageId: 'msg-pc2',
    })
    pc1.now = IN_WINDOW
    pc2.now = IN_WINDOW
    const [one, two] = await Promise.all([pc1.host.admit('sess-pc1'), pc2.host.admit('sess-pc2')])
    expect(one).toMatchObject({ admitted: true, occurrenceKey: `${REPO_A}|${ANCHOR}` })
    expect(two).toMatchObject({ admitted: true, occurrenceKey: `${REPO_A}|${ANCHOR}` })
    expect(readJournal(pc1.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]).toMatchObject({
      state: 'started',
      sessionId: 'sess-pc1',
    })
    expect(readJournal(pc2.stateDir).occurrences[`${REPO_A}|${ANCHOR}`]).toMatchObject({
      state: 'started',
      sessionId: 'sess-pc2',
    })
    expect(readJournal(pc1.stateDir).escalations).toEqual({})
    expect(readJournal(pc2.stateDir).escalations).toEqual({})
  })
})
