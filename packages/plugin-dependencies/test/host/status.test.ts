import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../../src/host/index.ts'
import {
  canonicalRepositoryId,
  normalizeRemoteUrl,
  normalizeRepositoryPath,
  resolveRepositories,
} from '../../src/host/repositories.ts'
import { createDependenciesHost } from '../../src/host/runtime.ts'
import { emptyJournal, writeJournal } from '../../src/host/state.ts'
import { DEPENDENCIES_STATUS_ROUTE } from '../../src/host/status-route.ts'
import {
  cleanupTemp,
  configureCluster,
  corruptClusterStatus,
  createFakeContext,
  FakePlacement,
  FakeSchedule,
  FIXED_NOW,
  fakeGit,
  makeHost,
  registryOf,
  removeCluster,
  tempDir,
} from './fakes.ts'

const winPath = (drive: string, tail: string): string => drive + ':' + tail

afterEach(cleanupTemp)

function hubWorkspaces() {
  return registryOf([
    {
      id: 'ws-a',
      title: 'Repo A',
      path: winPath('C', '\\fallback-a'),
      defaultEnvironmentId: 'env-a',
      mainDirectory: winPath('C', '\\work\\repo-a'),
    },
    { id: 'ws-dup', title: 'Repo A clone', path: winPath('C', '\\work\\repo-a-clone') },
    { id: 'ws-b', title: 'Repo B', path: winPath('C', '\\work\\repo-b') },
    { id: 'ws-notes', title: 'Notes', path: winPath('C', '\\work\\notes') },
    {
      id: 'ws-remote',
      title: 'Remote',
      path: winPath('C', '\\remote\\repo'),
      remote: { nodeId: 'n2' },
    },
    { id: 'ws-node', title: 'Node', path: winPath('C', '\\node\\repo'), nodeId: 'n2' },
  ])
}

function hubGit() {
  return fakeGit({
    [winPath('C', '\\work\\repo-a')]: { git: true, remote: 'https://github.com/Org/RepoA.git' },
    [winPath('C', '\\work\\repo-a-clone')]: { git: true, remote: 'git@github.com:org/repoa.git' },
    [winPath('C', '\\work\\repo-b')]: { git: true, remote: 'https://github.com/Org/RepoB.git' },
    [winPath('C', '\\work\\notes')]: { git: false },
    [winPath('C', '\\node\\repo')]: { git: true },
  })
}

const REPO_A = canonicalRepositoryId('github.com/org/repoa')
const REPO_B = canonicalRepositoryId('github.com/org/repob')

describe('Dependencies repository resolution', () => {
  it('normalizes remotes and paths into stable canonical repository ids', () => {
    expect(normalizeRemoteUrl('https://github.com/Org/RepoA.git')).toBe('github.com/org/repoa')
    expect(normalizeRemoteUrl('git@github.com:Org/RepoA.git')).toBe('github.com/org/repoa')
    expect(normalizeRemoteUrl('ssh://git@github.com/Org/RepoA.git')).toBe('github.com/org/repoa')
    expect(normalizeRemoteUrl('https://user:secret@GitHub.com/Org/RepoA/')).toBe(
      'github.com/org/repoa',
    )
    expect(normalizeRepositoryPath(winPath('C', '\\Work\\RepoA\\'))).toBe(
      winPath('c', '/work/repoa'),
    )
    expect(canonicalRepositoryId('https://github.com/Org/RepoA.git')).toBe(
      canonicalRepositoryId('git@github.com:org/repoa.git'),
    )
    expect(canonicalRepositoryId('https://github.com/Org/RepoA.git')).not.toBe(
      canonicalRepositoryId('https://github.com/org/repob.git'),
    )
    expect(canonicalRepositoryId(winPath('C', '\\Work\\RepoA'))).not.toBe(
      canonicalRepositoryId('https://github.com/org/repoa.git'),
    )
  })

  it('lists local Git repositories only, uses mainDirectory, dedupes, and defaults all Git selected', async () => {
    const repositories = await resolveRepositories(hubWorkspaces(), undefined, hubGit())
    expect(repositories).toEqual([
      {
        id: REPO_A,
        workspaceId: 'ws-a',
        title: 'Repo A',
        path: winPath('C', '\\work\\repo-a'),
        isGit: true,
        selected: true,
        probe: 'git',
      },
      {
        id: REPO_B,
        workspaceId: 'ws-b',
        title: 'Repo B',
        path: winPath('C', '\\work\\repo-b'),
        isGit: true,
        selected: true,
        probe: 'git',
      },
      {
        id: canonicalRepositoryId(winPath('c', '/work/notes')),
        workspaceId: 'ws-notes',
        title: 'Notes',
        path: winPath('C', '\\work\\notes'),
        isGit: false,
        selected: false,
        probe: 'non-git',
      },
    ])
  })

  it('keeps an explicit selection and never selects non-Git directories', async () => {
    const selectedA = await resolveRepositories(hubWorkspaces(), [REPO_A], hubGit())
    expect(selectedA.map((repo) => [repo.workspaceId, repo.selected])).toEqual([
      ['ws-a', true],
      ['ws-b', false],
      ['ws-notes', false],
    ])
    const empty = await resolveRepositories(hubWorkspaces(), [], hubGit())
    expect(empty.every((repo) => repo.selected === false)).toBe(true)
    const unknown = await resolveRepositories(
      hubWorkspaces(),
      [REPO_B, 'missing-id', canonicalRepositoryId(winPath('c', '/work/notes'))],
      hubGit(),
    )
    expect(unknown.filter((repo) => repo.selected).map((repo) => repo.workspaceId)).toEqual([
      'ws-b',
    ])
  })

  it('falls back to workspace.path and keeps git failures selectable as unavailable', async () => {
    const registry = registryOf([
      { id: 'ws-path', title: 'Path only', path: winPath('D', '\\work\\only') },
      {
        id: 'ws-broken',
        title: 'Broken env',
        path: winPath('D', '\\work\\fallback'),
        defaultEnvironmentId: 'env-missing',
      },
    ])
    const git = fakeGit({ [winPath('D', '\\work\\fallback')]: { git: true } })
    const repositories = await resolveRepositories(registry, undefined, git)
    expect(repositories.map((repo) => [repo.workspaceId, repo.path, repo.isGit])).toEqual([
      ['ws-path', winPath('D', '\\work\\only'), false],
      ['ws-broken', winPath('D', '\\work\\fallback'), true],
    ])

    const failing = async () => {
      throw new Error('git is not installed')
    }
    const failed = await resolveRepositories(registry, undefined, failing)
    expect(failed.every((repo) => repo.probe === 'unavailable')).toBe(true)
    expect(failed.every((repo) => repo.isGit === true && repo.selected === true)).toBe(true)
  })

  it('returns no repositories when the workspace registry is unavailable', async () => {
    await expect(resolveRepositories(undefined, undefined, hubGit())).resolves.toEqual([])
    await expect(resolveRepositories({} as never, undefined, hubGit())).resolves.toEqual([])
  })
})

describe('Dependencies status route', () => {
  it('registers the literal GET status route and serves the snapshot without Schedule', async () => {
    const root = tempDir()
    const remoteDir = join(root, 'remote-agents')
    const fake = createFakeContext({ workspaceRegistry: hubWorkspaces() })
    const options = {
      stateDir: join(root, 'dependencies'),
      now: () => FIXED_NOW,
      timeZone: 'UTC',
      git: hubGit(),
      log: () => undefined,
    }
    apply(fake.ctx as never, { remoteAgentsStateDir: remoteDir }, options)
    expect(fake.routes).toHaveLength(1)
    const route = fake.routes[0] as (typeof fake.routes)[number]
    expect(route.path).toBe(DEPENDENCIES_STATUS_ROUTE)
    expect(route.path).toBe('/api/plugins/dsh-studio-dependencies/status')
    expect(route.methods).toEqual(['GET'])
    expect(route.requestBody).toBe('buffered')

    const post = await route.fetch(
      new Request('http://local.test/api/plugins/dsh-studio-dependencies/status', {
        method: 'POST',
      }),
    )
    expect(post.status).toBe(405)

    const { status, body } = await fake.fetchStatus()
    expect(status).toBe(200)
    expect(body).toEqual({
      placement: {
        status: 'unconfigured',
        mode: 'standalone',
        previouslyConfigured: false,
        confirmationRequired: false,
        confirmationId: null,
        providerAvailable: false,
        reason: null,
      },
      frequency: 'weekly',
      nextRunAt: '2027-01-04T09:00:00.000Z',
      repositories: [
        {
          id: REPO_A,
          workspaceId: 'ws-a',
          title: 'Repo A',
          path: winPath('C', '\\work\\repo-a'),
          isGit: true,
          selected: true,
        },
        {
          id: REPO_B,
          workspaceId: 'ws-b',
          title: 'Repo B',
          path: winPath('C', '\\work\\repo-b'),
          isGit: true,
          selected: true,
        },
        {
          id: canonicalRepositoryId(winPath('c', '/work/notes')),
          workspaceId: 'ws-notes',
          title: 'Notes',
          path: winPath('C', '\\work\\notes'),
          isGit: false,
          selected: false,
        },
      ],
      escalations: [],
    })
  })

  it('reports journal escalations in the status snapshot', async () => {
    const root = tempDir()
    const remoteDir = join(root, 'remote-agents')
    const stateDir = join(root, 'dependencies')
    writeJournal(stateDir, {
      ...emptyJournal(),
      escalations: {
        'repo-b|2026-12-21T09:00:00.000Z': {
          key: 'repo-b|2026-12-21T09:00:00.000Z',
          occurrenceKey: 'repo-b|2026-12-21T09:00:00.000Z',
          occurrenceAt: '2026-12-21T09:00:00.000Z',
          repository: 'Repo B',
          repoId: 'repo-b',
          cause: 'runtime crash',
          status: 'published',
          url: 'https://forge.example/dsh-studio/issues/7',
          createdAt: '2026-12-21T10:00:00.000Z',
          updatedAt: '2026-12-21T11:00:00.000Z',
        },
        'repo-a|2026-12-28T09:00:00.000Z': {
          key: 'repo-a|2026-12-28T09:00:00.000Z',
          occurrenceKey: 'repo-a|2026-12-28T09:00:00.000Z',
          occurrenceAt: '2026-12-28T09:00:00.000Z',
          repository: 'Repo A',
          repoId: 'repo-a',
          cause: 'not-started',
          status: 'pending',
          url: null,
          createdAt: '2026-12-28T10:00:00.000Z',
          updatedAt: '2026-12-28T10:00:00.000Z',
        },
      },
    })
    const fake = createFakeContext({ workspaceRegistry: hubWorkspaces() })
    const host = makeHost(fake, { remoteAgentsStateDir: remoteDir }, { stateDir, git: hubGit() })
    const payload = await host.status()
    expect(payload.escalations).toEqual([
      {
        key: 'repo-b|2026-12-21T09:00:00.000Z',
        occurrenceAt: '2026-12-21T09:00:00.000Z',
        repository: 'Repo B',
        cause: 'runtime crash',
        status: 'published',
        url: 'https://forge.example/dsh-studio/issues/7',
      },
      {
        key: 'repo-a|2026-12-28T09:00:00.000Z',
        occurrenceAt: '2026-12-28T09:00:00.000Z',
        repository: 'Repo A',
        cause: 'not-started',
        status: 'pending',
        url: null,
      },
    ])
  })

  it('computes nextRunAt for weekly, biweekly, and monthly in the local time zone', async () => {
    const root = tempDir()
    const remoteDir = join(root, 'remote-agents')
    const now = Date.parse('2027-01-05T10:00:00.000Z')
    const fake = createFakeContext({ workspaceRegistry: registryOf([]) })

    const weekly = await makeHost(
      fake,
      { remoteAgentsStateDir: remoteDir },
      { stateDir: join(root, 's1'), now: () => now, timeZone: 'UTC' },
    ).status()
    expect(weekly.frequency).toBe('weekly')
    expect(weekly.nextRunAt).toBe('2027-01-11T09:00:00.000Z')

    const biweekly = await makeHost(
      fake,
      { remoteAgentsStateDir: remoteDir, frequency: 'biweekly' },
      { stateDir: join(root, 's2'), now: () => now, timeZone: 'UTC' },
    ).status()
    expect(biweekly.frequency).toBe('biweekly')
    expect(biweekly.nextRunAt).toBe('2027-01-11T09:00:00.000Z')

    const monthly = await makeHost(
      fake,
      { remoteAgentsStateDir: remoteDir, frequency: 'monthly' },
      { stateDir: join(root, 's3'), now: () => now, timeZone: 'UTC' },
    ).status()
    expect(monthly.frequency).toBe('monthly')
    expect(monthly.nextRunAt).toBe('2027-02-01T09:00:00.000Z')

    const moscow = await makeHost(
      fake,
      { remoteAgentsStateDir: remoteDir },
      {
        stateDir: join(root, 's4'),
        now: () => FIXED_NOW,
        timeZone: () => 'Europe/Moscow',
      },
    ).status()
    expect(moscow.nextRunAt).toBe('2027-01-04T06:00:00.000Z')
  })
})

describe('Dependencies placement status', () => {
  async function placementOf(input: {
    readonly configured?: 'cluster' | 'removed' | 'unknown' | 'fresh'
    readonly withPlacement?: boolean
    readonly config?: Record<string, unknown>
  }) {
    const root = tempDir()
    const remoteDir = join(root, 'remote-agents')
    if (input.configured === 'cluster') configureCluster(remoteDir)
    if (input.configured === 'removed') removeCluster(remoteDir, { removalId: 'removal-1' })
    if (input.configured === 'unknown') corruptClusterStatus(remoteDir)
    const schedule = new FakeSchedule()
    const placement = input.withPlacement === false ? undefined : new FakePlacement(schedule)
    const fake = createFakeContext({
      schedule,
      placement,
      workspaceRegistry: registryOf([]),
    })
    const host = createDependenciesHost(
      fake.ctx,
      {
        remoteAgentsStateDir: remoteDir,
        ...input.config,
      },
      {
        stateDir: join(root, 'state'),
        now: () => FIXED_NOW,
        timeZone: 'UTC',
        git: fakeGit({}),
        log: () => undefined,
      },
    )
    return (await host.status()).placement
  }

  it('uses cluster mode for configured setups with an available placement service', async () => {
    expect(await placementOf({ configured: 'cluster' })).toEqual({
      status: 'configured',
      mode: 'cluster',
      previouslyConfigured: true,
      confirmationRequired: false,
      confirmationId: null,
      providerAvailable: true,
      reason: null,
    })
  })

  it('blocks configured clusters when the placement service is unavailable', async () => {
    const placement = await placementOf({ configured: 'cluster', withPlacement: false })
    expect(placement).toMatchObject({
      status: 'configured',
      mode: 'blocked',
      providerAvailable: false,
    })
    expect(typeof placement.reason).toBe('string')
    expect(placement.reason).not.toBe('')
  })

  it('blocks unknown setup status', async () => {
    const placement = await placementOf({ configured: 'unknown', withPlacement: false })
    expect(placement).toMatchObject({ status: 'unknown', mode: 'blocked' })
    expect(typeof placement.reason).toBe('string')
    expect(placement.reason).not.toBe('')
  })

  it('uses standalone fresh mode without a cluster', async () => {
    expect(await placementOf({ configured: 'fresh', withPlacement: false })).toMatchObject({
      status: 'unconfigured',
      mode: 'standalone',
      previouslyConfigured: false,
      confirmationRequired: false,
      confirmationId: null,
      reason: null,
    })
  })

  it('requires explicit standalone confirmation bound to the observed removal', async () => {
    const removed = await placementOf({ configured: 'removed', withPlacement: false })
    expect(removed).toEqual({
      status: 'unconfigured',
      mode: 'blocked',
      previouslyConfigured: true,
      confirmationRequired: true,
      confirmationId: 'removal-1',
      providerAvailable: false,
      reason: 'cluster setup was removed; confirm standalone mode for this removal',
    })

    const confirmed = await placementOf({
      configured: 'removed',
      withPlacement: false,
      config: { standaloneConfirmedFor: 'removal-1' },
    })
    expect(confirmed).toMatchObject({
      status: 'unconfigured',
      mode: 'standalone',
      previouslyConfigured: true,
      confirmationRequired: false,
      confirmationId: null,
      reason: null,
    })

    const wrong = await placementOf({
      configured: 'removed',
      withPlacement: false,
      config: { standaloneConfirmedFor: 'removal-old' },
    })
    expect(wrong.mode).toBe('blocked')
    expect(wrong.confirmationRequired).toBe(true)
    expect(wrong.confirmationId).toBe('removal-1')
  })

  it('does not leak an old confirmation into a later removal cycle', async () => {
    const root = tempDir()
    const remoteDir = join(root, 'remote-agents')
    removeCluster(remoteDir, { removalId: 'removal-2' })
    const fake = createFakeContext({ workspaceRegistry: registryOf([]) })
    const host = createDependenciesHost(
      fake.ctx,
      {
        remoteAgentsStateDir: remoteDir,
        standaloneConfirmedFor: 'removal-1',
      },
      {
        stateDir: join(root, 'state'),
        now: () => FIXED_NOW,
        timeZone: 'UTC',
        git: fakeGit({}),
        log: () => undefined,
      },
    )
    const placement = (await host.status()).placement
    expect(placement.mode).toBe('blocked')
    expect(placement.confirmationRequired).toBe(true)
    expect(placement.confirmationId).toBe('removal-2')
  })
})
