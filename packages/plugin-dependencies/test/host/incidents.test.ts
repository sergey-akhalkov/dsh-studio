import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { escalationPrompt, maintenancePrompt } from '../../src/host/prompts.ts'
import { canonicalRepositoryId } from '../../src/host/repositories.ts'
import {
  createDependenciesHost,
  type DependenciesRuntime,
  type HostOptions,
  type RuntimeEvidence,
} from '../../src/host/runtime.ts'
import { readBindings, readJournal } from '../../src/host/state.ts'
import { createDependenciesTools } from '../../src/host/tools.ts'
import {
  cleanupTemp,
  configureCluster,
  createFakeContext,
  FakePlacement,
  FakeSchedule,
  fakeGit,
  registryOf,
  type TestWorkspace,
  tempDir,
} from './fakes.ts'

const winPath = (drive: string, tail: string): string => drive + ':' + tail

afterEach(cleanupTemp)

const REPO_A = canonicalRepositoryId('github.com/org/repoa')
const START = Date.parse('2026-12-28T08:00:00.000Z')
const ANCHOR = '2026-12-28T09:00:00.000Z'
const KEY = `${REPO_A}|${ANCHOR}`
const PAST_DEADLINE = Date.parse('2026-12-28T09:30:00.000Z')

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
    readonly configured?: 'cluster'
    readonly withPlacement?: boolean
    readonly config?: Record<string, unknown>
    readonly stateDir?: string
    readonly now?: number
    readonly runtimeEvidence?: (start: number, end: number) => RuntimeEvidence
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
    workspaceRegistry: registryOf(repos),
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
    ...(input.runtimeEvidence === undefined ? {} : { runtimeEvidence: input.runtimeEvidence }),
  }
  ;(world as { options: HostOptions }).options = options
  ;(world as { host: DependenciesRuntime }).host = createDependenciesHost(
    fake.ctx,
    world.config,
    options,
  )
  return world
}

function occurrenceOf(world: World, key = KEY) {
  return readJournal(world.stateDir).occurrences[key]
}

async function startAndPassDeadline(world: World): Promise<string> {
  await world.host.start()
  const binding = readBindings(world.stateDir)[0]
  if (binding === undefined) throw new Error('binding was not created')
  world.now = PAST_DEADLINE
  await world.host.reconcile()
  return binding.taskId
}

describe('Standalone missed-occurrence evidence', () => {
  it('queues a proven miss when the Host ran through the window', async () => {
    const world = makeWorld({ runtimeEvidence: () => 'running' })
    await startAndPassDeadline(world)

    const occurrence = occurrenceOf(world)
    expect(occurrence).toMatchObject({
      occurrenceKey: KEY,
      repoId: REPO_A,
      repository: 'Repo A',
      scheduledAt: ANCHOR,
      state: 'skipped',
      reason: 'not-started',
      scope: 'proven',
      localEvidence: true,
      provenMiss: true,
      escalationKey: KEY,
    })
    const escalation = readJournal(world.stateDir).escalations[KEY]
    expect(escalation).toMatchObject({
      key: KEY,
      occurrenceKey: KEY,
      occurrenceAt: ANCHOR,
      repository: 'Repo A',
      repoId: REPO_A,
      cause: 'not-started',
      status: 'pending',
      url: null,
    })
    const status = await world.host.status()
    expect(status.escalations).toEqual([
      {
        key: KEY,
        occurrenceAt: ANCHOR,
        repository: 'Repo A',
        cause: 'not-started',
        status: 'pending',
        url: null,
      },
    ])
    expect(world.schedule.historyRecords.size).toBe(0)
  })

  it('records host-offline without escalation when the Host was not running for the window', async () => {
    const world = makeWorld({ runtimeEvidence: () => 'offline' })
    await startAndPassDeadline(world)
    expect(occurrenceOf(world)).toMatchObject({
      state: 'skipped',
      reason: 'host-offline',
    })
    expect(readJournal(world.stateDir).escalations).toEqual({})
    expect((await world.host.status()).escalations).toEqual([])
  })

  it('records unknown without escalation when runtime evidence is insufficient', async () => {
    const world = makeWorld({ runtimeEvidence: () => 'unknown' })
    await startAndPassDeadline(world)
    expect(occurrenceOf(world)).toMatchObject({
      state: 'unknown',
      reason: 'insufficient-runtime-evidence',
      scope: 'local',
      localEvidence: true,
    })
    expect(readJournal(world.stateDir).escalations).toEqual({})
  })

  it('uses the recorded Host start time as production evidence for running, offline, and unknown', async () => {
    const running = makeWorld()
    await startAndPassDeadline(running)
    expect(occurrenceOf(running)).toMatchObject({
      state: 'skipped',
      reason: 'not-started',
      provenMiss: true,
      scope: 'proven',
    })
    expect(readJournal(running.stateDir).escalations[KEY]?.status).toBe('pending')

    const offline = makeWorld()
    await offline.host.start()
    expect(readBindings(offline.stateDir)).toHaveLength(1)
    offline.now = Date.parse('2026-12-28T08:30:00.000Z')
    await offline.host.stopHostCleanly()
    const offlineRestart = createDependenciesHost(offline.fake.ctx, offline.config, offline.options)
    offline.now = PAST_DEADLINE
    await offlineRestart.start()
    expect(occurrenceOf(offline)).toMatchObject({ state: 'skipped', reason: 'host-offline' })
    expect(readJournal(offline.stateDir).escalations).toEqual({})

    const insufficient = makeWorld()
    await insufficient.host.start()
    expect(readBindings(insufficient.stateDir)).toHaveLength(1)
    const insufficientRestart = createDependenciesHost(
      insufficient.fake.ctx,
      insufficient.config,
      insufficient.options,
    )
    insufficient.now = Date.parse('2026-12-28T09:05:00.000Z')
    await insufficientRestart.start()
    expect(occurrenceOf(insufficient)).toBeUndefined()
    insufficient.now = PAST_DEADLINE
    await insufficientRestart.reconcile()
    expect(occurrenceOf(insufficient)).toMatchObject({
      state: 'unknown',
      reason: 'insufficient-runtime-evidence',
    })
    expect(readJournal(insufficient.stateDir).escalations).toEqual({})
  })

  it('makes the escalation reachable through status and incidents without a later maintenance run', async () => {
    const world = makeWorld({ runtimeEvidence: () => 'running' })
    await world.host.start()
    world.now = PAST_DEADLINE
    await world.host.reconcile()
    const status = await world.host.status()
    expect(status.escalations.map((escalation) => escalation.key)).toEqual([KEY])
    const listed = (await world.host.incidents({ action: 'list' })) as {
      escalations: Array<{ key: string }>
    }
    expect(listed.escalations.map((escalation) => escalation.key)).toEqual([KEY])
    expect(world.schedule.historyRecords.size).toBe(0)
  })
})

describe('Cluster local miss evidence', () => {
  it('records unknown local evidence with no automatic escalation when no observation exists', async () => {
    const world = makeWorld({ configured: 'cluster' })
    await startAndPassDeadline(world)

    expect(occurrenceOf(world)).toMatchObject({
      state: 'unknown',
      reason: 'no-local-evidence',
      cause: 'no-local-evidence',
      scope: 'local',
      localEvidence: true,
    })
    expect(readJournal(world.stateDir).escalations).toEqual({})
    expect((await world.host.status()).escalations).toEqual([])
    const listed = (await world.host.incidents({ action: 'list' })) as {
      escalations: unknown[]
      occurrences: Array<Record<string, unknown>>
    }
    expect(listed.escalations).toEqual([])
    expect(listed.occurrences).toEqual([
      {
        occurrenceKey: KEY,
        repository: 'Repo A',
        occurrenceAt: ANCHOR,
        state: 'unknown',
        reason: 'no-local-evidence',
        cause: 'no-local-evidence',
        scope: 'local',
        confirmable: true,
      },
    ])
  })

  it('consumes suppression observations and acknowledges them with their leadership snapshot', async () => {
    const world = makeWorld({ configured: 'cluster' })
    await world.host.start()
    const binding = readBindings(world.stateDir)[0]
    const placement = world.placement
    if (binding === undefined || placement === undefined) throw new Error('missing setup')
    placement.observations = [
      {
        id: 'obs-1',
        taskId: binding.taskId,
        messageId: 'msg-1',
        occurrenceAt: ANCHOR,
        cause: 'non-leader-active-leader',
        leadership: {
          activeLeader: true,
          quorum: true,
          leaderNodeId: 'node-2',
          term: 2,
          epoch: 4,
        },
        recordedAt: '2026-12-28T09:00:01.000Z',
      },
    ]
    world.now = PAST_DEADLINE
    await world.host.reconcile()

    expect(occurrenceOf(world)).toMatchObject({
      state: 'unknown',
      reason: 'suppressed-non-leader',
      cause: 'non-leader-active-leader',
      scope: 'local',
      localEvidence: true,
      leadership: {
        activeLeader: true,
        quorum: true,
        leaderNodeId: 'node-2',
        term: 2,
        epoch: 4,
      },
      messageId: 'msg-1',
    })
    expect(placement.acknowledgeCalls).toEqual([['obs-1']])
    expect(placement.observations).toEqual([])
    expect(readJournal(world.stateDir).escalations).toEqual({})
  })

  it.each([
    ['no-active-leader', 'no-active-leader'],
    ['no-quorum', 'no-quorum'],
    ['unknown', 'unknown-suppression'],
  ] as const)(
    'records local %s suppression as unknown without escalation',
    async (cause, reason) => {
      const world = makeWorld({ configured: 'cluster' })
      await world.host.start()
      const binding = readBindings(world.stateDir)[0]
      const placement = world.placement
      if (binding === undefined || placement === undefined) throw new Error('missing setup')
      placement.snapshot = { activeLeader: false, quorum: cause !== 'no-quorum' }
      placement.observations = [
        {
          id: `obs-${cause}`,
          taskId: binding.taskId,
          occurrenceAt: ANCHOR,
          cause,
          leadership: { ...placement.snapshot },
          recordedAt: '2026-12-28T09:00:01.000Z',
        },
      ]
      world.now = PAST_DEADLINE
      await world.host.reconcile()
      expect(occurrenceOf(world)).toMatchObject({
        state: 'unknown',
        cause,
        reason,
        scope: 'local',
        localEvidence: true,
      })
      expect(readJournal(world.stateDir).escalations).toEqual({})
    },
  )

  it('converges repeated observations for one occurrence into a single record', async () => {
    const world = makeWorld({ configured: 'cluster' })
    await world.host.start()
    const binding = readBindings(world.stateDir)[0]
    const placement = world.placement
    if (binding === undefined || placement === undefined) throw new Error('missing setup')
    placement.observations = [
      {
        id: 'obs-a',
        taskId: binding.taskId,
        messageId: 'msg-a',
        occurrenceAt: ANCHOR,
        cause: 'no-quorum',
        leadership: { activeLeader: false, quorum: false },
        recordedAt: '2026-12-28T09:00:01.000Z',
      },
      {
        id: 'obs-b',
        taskId: binding.taskId,
        messageId: 'msg-b',
        occurrenceAt: ANCHOR,
        cause: 'no-quorum',
        leadership: { activeLeader: false, quorum: false },
        recordedAt: '2026-12-28T09:00:02.000Z',
      },
    ]
    world.now = PAST_DEADLINE
    await world.host.reconcile()
    expect(Object.keys(readJournal(world.stateDir).occurrences)).toEqual([KEY])
    expect(placement.acknowledgeCalls).toEqual([['obs-a', 'obs-b']])
    expect(readJournal(world.stateDir).escalations).toEqual({})

    placement.observations = [
      {
        id: 'obs-c',
        taskId: binding.taskId,
        messageId: 'msg-c',
        occurrenceAt: ANCHOR,
        cause: 'no-quorum',
        leadership: { activeLeader: false, quorum: false },
        recordedAt: '2026-12-28T09:00:03.000Z',
      },
    ]
    world.now = PAST_DEADLINE + 60_000
    await world.host.reconcile()
    expect(Object.keys(readJournal(world.stateDir).occurrences)).toEqual([KEY])
    expect(placement.acknowledgeCalls).toEqual([['obs-a', 'obs-b'], ['obs-c']])
    expect(readJournal(world.stateDir).escalations).toEqual({})
  })

  it('does not escalate an isolated no-quorum node while another PC starts inside the window', async () => {
    const sharedRoot = tempDir()
    const remoteDir = join(sharedRoot, 'remote-agents')
    configureCluster(remoteDir)
    const isolated = makeWorld({ configured: 'cluster', sharedRemoteDir: remoteDir })
    await isolated.host.start()
    const isolatedBinding = readBindings(isolated.stateDir)[0]
    const isolatedPlacement = isolated.placement
    if (isolatedBinding === undefined || isolatedPlacement === undefined) {
      throw new Error('missing isolated setup')
    }
    isolatedPlacement.snapshot = { activeLeader: false, quorum: false }
    isolatedPlacement.observations = [
      {
        id: 'obs-no-quorum',
        taskId: isolatedBinding.taskId,
        occurrenceAt: ANCHOR,
        cause: 'no-quorum',
        leadership: { activeLeader: false, quorum: false },
        recordedAt: '2026-12-28T09:00:01.000Z',
      },
    ]
    isolated.now = PAST_DEADLINE
    await isolated.host.reconcile()

    const leader = makeWorld({ configured: 'cluster', sharedRemoteDir: remoteDir })
    await leader.host.start()
    const leaderBinding = readBindings(leader.stateDir)[0]
    if (leaderBinding === undefined) throw new Error('missing leader binding')
    expect(leaderBinding.repoId).toBe(REPO_A)
    leader.schedule.deliver(leaderBinding.taskId, {
      scheduledAt: ANCHOR,
      targetSessionId: 'sess-leader',
      messageId: 'msg-leader',
    })
    leader.now = Date.parse('2026-12-28T09:05:00.000Z')
    const admitted = (await leader.host.admit('sess-leader')) as Record<string, unknown>
    expect(admitted.admitted).toBe(true)
    const finished = (await leader.host.finish('sess-leader', { outcome: 'completed' })) as Record<
      string,
      unknown
    >
    expect(finished.recorded).toBe(true)

    expect(occurrenceOf(isolated)).toMatchObject({
      state: 'unknown',
      cause: 'no-quorum',
      scope: 'local',
    })
    expect(occurrenceOf(leader)).toMatchObject({ state: 'completed' })
    expect(readJournal(isolated.stateDir).escalations).toEqual({})
    expect(readJournal(leader.stateDir).escalations).toEqual({})
    expect((await isolated.host.status()).escalations).toEqual([])
    expect((await leader.host.status()).escalations).toEqual([])
  })

  it('does not escalate after a leader change before the window end', async () => {
    const world = makeWorld({ configured: 'cluster' })
    await world.host.start()
    const placement = world.placement
    if (placement === undefined) throw new Error('missing placement')
    placement.snapshot = { activeLeader: false, quorum: true, leaderNodeId: 'node-2', term: 2 }
    world.now = PAST_DEADLINE
    await world.host.reconcile()
    expect(occurrenceOf(world)).toMatchObject({
      state: 'unknown',
      reason: 'no-local-evidence',
      scope: 'local',
    })
    expect(readJournal(world.stateDir).escalations).toEqual({})
  })
})

describe('dependencies_incidents owner confirmation and publication records', () => {
  async function clusterUnknownWorld(): Promise<World> {
    const world = makeWorld({ configured: 'cluster' })
    await startAndPassDeadline(world)
    return world
  }

  it('promotes a local unknown cluster occurrence to a pending escalation on owner confirm', async () => {
    const world = await clusterUnknownWorld()
    const confirmed = (await world.host.incidents({
      action: 'confirm',
      occurrenceKey: KEY,
    })) as Record<string, unknown>
    expect(confirmed.confirmed).toBe(true)
    const escalation = confirmed.escalation as Record<string, unknown>
    expect(escalation).toMatchObject({
      key: KEY,
      occurrenceKey: KEY,
      occurrenceAt: ANCHOR,
      repository: 'Repo A',
      repoId: REPO_A,
      cause: 'owner-confirmed:no-local-evidence',
      status: 'pending',
      url: null,
      confirmedByOwner: true,
    })
    const journal = readJournal(world.stateDir)
    expect(journal.escalations[KEY]).toMatchObject({
      status: 'pending',
      confirmedByOwner: true,
      cause: 'owner-confirmed:no-local-evidence',
    })
    expect(journal.occurrences[KEY]).toMatchObject({
      confirmedByOwner: true,
      escalationKey: KEY,
    })

    const repeat = (await world.host.incidents({
      action: 'confirm',
      occurrenceKey: KEY,
    })) as Record<string, unknown>
    expect(repeat.confirmed).toBe(true)
    expect(Object.keys(readJournal(world.stateDir).escalations)).toEqual([KEY])
    const status = await world.host.status()
    expect(status.escalations).toEqual([
      {
        key: KEY,
        occurrenceAt: ANCHOR,
        repository: 'Repo A',
        cause: 'owner-confirmed:no-local-evidence',
        status: 'pending',
        url: null,
      },
    ])
  })

  it('refuses to confirm started, completed, failed, blocked, or skipped occurrences', async () => {
    for (const outcome of ['started', 'completed', 'failed', 'blocked'] as const) {
      const world = makeWorld({ configured: 'cluster' })
      await world.host.start()
      const binding = readBindings(world.stateDir)[0]
      if (binding === undefined) throw new Error('missing binding')
      world.schedule.deliver(binding.taskId, {
        scheduledAt: ANCHOR,
        targetSessionId: 'sess-1',
      })
      world.now = Date.parse('2026-12-28T09:05:00.000Z')
      const admitted = (await world.host.admit('sess-1')) as Record<string, unknown>
      expect(admitted.admitted).toBe(true)
      if (outcome !== 'started') {
        await world.host.finish('sess-1', { outcome })
      }
      const refused = (await world.host.incidents({
        action: 'confirm',
        occurrenceKey: KEY,
      })) as Record<string, unknown>
      expect(refused).toMatchObject({ confirmed: false, reason: 'not-confirmable' })
      expect(readJournal(world.stateDir).escalations).toEqual({})
    }

    const skipped = makeWorld({ runtimeEvidence: () => 'running' })
    await startAndPassDeadline(skipped)
    const refused = (await skipped.host.incidents({
      action: 'confirm',
      occurrenceKey: KEY,
    })) as Record<string, unknown>
    expect(refused).toMatchObject({ confirmed: false, reason: 'not-confirmable' })

    const missing = await clusterUnknownWorld()
    const notFound = (await missing.host.incidents({
      action: 'confirm',
      occurrenceKey: 'repo-missing|2026-12-28T09:00:00.000Z',
    })) as Record<string, unknown>
    expect(notFound).toMatchObject({ confirmed: false, reason: 'occurrence-not-found' })
  })

  it('lists escalations and confirmable occurrences, and returns escalation instructions', async () => {
    const world = await clusterUnknownWorld()
    await world.host.incidents({ action: 'confirm', occurrenceKey: KEY })

    const listed = (await world.host.incidents({ action: 'list' })) as {
      escalations: Array<Record<string, unknown>>
      occurrences: Array<Record<string, unknown>>
    }
    expect(listed.escalations).toHaveLength(1)
    expect(listed.escalations[0]).toMatchObject({ key: KEY, status: 'pending', url: null })
    expect(listed.occurrences).toEqual([
      {
        occurrenceKey: KEY,
        repository: 'Repo A',
        occurrenceAt: ANCHOR,
        state: 'unknown',
        reason: 'no-local-evidence',
        cause: 'no-local-evidence',
        scope: 'local',
        confirmable: true,
      },
    ])

    const instructions = (await world.host.incidents({ action: 'instructions' })) as Record<
      string,
      unknown
    >
    expect(instructions.instructions).toBe(escalationPrompt())
    expect(instructions.instructions).not.toBe(maintenancePrompt())
    expect(instructions.escalation).toBeUndefined()

    const withIncident = (await world.host.incidents({
      action: 'instructions',
      incidentKey: KEY,
    })) as Record<string, unknown>
    expect(withIncident.instructions).toBe(escalationPrompt())
    expect(withIncident.escalation).toMatchObject({ key: KEY, status: 'pending' })
  })

  it('records publication results on one durable record, preserves the URL, and never launches maintenance', async () => {
    const world = await clusterUnknownWorld()
    await world.host.incidents({ action: 'confirm', occurrenceKey: KEY })
    const occurrencesBefore = JSON.stringify(readJournal(world.stateDir).occurrences)

    const published = (await world.host.incidents({
      action: 'record',
      incidentKey: KEY,
      outcome: 'published',
      url: 'https://forge.example/dsh-studio/issues/7',
    })) as Record<string, unknown>
    expect(published.recorded).toBe(true)
    expect(published.escalation).toMatchObject({
      key: KEY,
      status: 'published',
      url: 'https://forge.example/dsh-studio/issues/7',
    })

    const blocked = (await world.host.incidents({
      action: 'record',
      incidentKey: KEY,
      outcome: 'blocked',
      note: 'forge access denied',
    })) as Record<string, unknown>
    expect(blocked.recorded).toBe(true)
    expect(blocked.escalation).toMatchObject({
      key: KEY,
      status: 'blocked',
      url: 'https://forge.example/dsh-studio/issues/7',
      note: 'forge access denied',
    })
    expect(Object.keys(readJournal(world.stateDir).escalations)).toEqual([KEY])

    const dismissed = (await world.host.incidents({
      action: 'record',
      incidentKey: KEY,
      outcome: 'dismissed',
      note: 'not a plugin bug',
    })) as Record<string, unknown>
    expect(dismissed.escalation).toMatchObject({ status: 'dismissed', note: 'not a plugin bug' })
    const dismissAction = (await world.host.incidents({
      action: 'dismiss',
      incidentKey: KEY,
      note: 'owner dismissed',
    })) as Record<string, unknown>
    expect(dismissAction.escalation).toMatchObject({ status: 'dismissed', note: 'owner dismissed' })
    expect(Object.keys(readJournal(world.stateDir).escalations)).toEqual([KEY])

    const status = await world.host.status()
    expect(status.escalations[0]).toMatchObject({
      key: KEY,
      status: 'dismissed',
      url: 'https://forge.example/dsh-studio/issues/7',
    })
    expect(JSON.stringify(readJournal(world.stateDir).occurrences)).toBe(occurrencesBefore)

    const missing = (await world.host.incidents({
      action: 'record',
      incidentKey: 'missing|2026-12-28T09:00:00.000Z',
      outcome: 'published',
      url: 'https://forge.example/other',
    })) as Record<string, unknown>
    expect(missing).toMatchObject({ recorded: false, reason: 'escalation-not-found' })
    const invalid = (await world.host.incidents({
      action: 'record',
      incidentKey: KEY,
      outcome: 'published-ish',
    })) as Record<string, unknown>
    expect(invalid).toMatchObject({ recorded: false, reason: 'invalid-outcome' })
    expect(readJournal(world.stateDir).escalations[KEY]?.status).toBe('dismissed')

    const admitRefused = (await world.host.admit('sess-1')) as Record<string, unknown>
    expect(admitRefused.admitted).toBe(false)
    expect(admitRefused.instructions).toBeUndefined()
  })

  it('is usable from any session and requires no session binding', async () => {
    const world = await clusterUnknownWorld()
    const tool = createDependenciesTools(world.host).find(
      (definition) => definition.name === 'dependencies_incidents',
    )
    if (tool === undefined) throw new Error('missing incidents tool')
    const fromOther = (await tool.execute({ action: 'list' }, {
      agent: { session: { id: 'unrelated-session' } },
      signal: new AbortController().signal,
    } as never)) as { escalations: unknown[] }
    expect(fromOther.escalations).toEqual([])
    const withoutAgent = (await tool.execute({ action: 'list' }, {
      signal: new AbortController().signal,
    } as never)) as { escalations: unknown[] }
    expect(withoutAgent.escalations).toEqual([])
  })
})
