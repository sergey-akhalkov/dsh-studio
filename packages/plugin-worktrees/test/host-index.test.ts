import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { RepositoryFacts, RepositoryIdentity, WorktreeFacts } from '../src/host/git.ts'
import {
  defaultGitRunner,
  type GitRunner,
  listCheckouts,
  readRepository,
  resolveRepositoryIdentity,
} from '../src/host/git.ts'
import * as entry from '../src/host/index.ts'
import { createWorktreeHost, type WorktreeHost } from '../src/host/index.ts'
import { workspaceId } from '../src/host/overview.ts'
import type { SweepReport } from '../src/host/report.ts'
import {
  createWorktreeRoutes,
  type FetchRoute,
  type ListPayload,
  type ReportsPayload,
  WORKTREE_REPORTS_ROUTE,
  WORKTREE_SWEEP_ROUTE,
  WORKTREES_ROUTE,
} from '../src/host/routes.ts'
import type { ScheduleClock } from '../src/host/schedule.ts'

/**
 * Host-entry behavior: the published Config schema, manual-sweep enrollment,
 * bare report roots, refresh failures, disposal, and target retention across a
 * provider replacement.
 */

const temporary: string[] = []

afterAll(async () => {
  await Promise.all(
    temporary.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }),
  )
})

interface Timer {
  readonly id: number
  readonly at: number
  readonly callback: () => void
}

class FakeClock implements ScheduleClock {
  time: number
  readonly timers: Timer[] = []
  private nextId = 0

  constructor(time: number) {
    this.time = time
  }

  now(): number {
    return this.time
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    this.nextId += 1
    const timer: Timer = { id: this.nextId, at: this.time + delayMs, callback }
    this.timers.push(timer)
    return timer.id
  }

  clearTimeout(handle: unknown): void {
    const index = this.timers.findIndex((timer) => timer.id === handle)
    if (index !== -1) this.timers.splice(index, 1)
  }

  async advance(ms: number): Promise<void> {
    const target = this.time + ms
    for (;;) {
      const due = [...this.timers]
        .filter((timer) => timer.at <= target)
        .sort((left, right) => left.at - right.at)[0]
      if (due === undefined) break
      this.clearTimeout(due.id)
      this.time = due.at
      due.callback()
      await flush()
    }
    this.time = Math.max(this.time, target)
  }
}

async function flush(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve()
}

async function waitFor(check: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const started = Date.now()
  while (!(await check())) {
    if (Date.now() - started > 20_000) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

async function newDirectory(prefix = 'worktrees-host-index-'): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  temporary.push(directory)
  return directory
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

/** Git's print form of a fixture path, resolving a short 8.3 temp name first. */
function gitPath(path: string): string {
  let current = resolve(path)
  const missing: string[] = []
  for (;;) {
    try {
      const real = realpathSync.native(current)
      const whole = missing.length === 0 ? real : join(real, ...missing.reverse())
      return whole.replaceAll('\\', '/')
    } catch {
      const parent = dirname(current)
      if (parent === current) return resolve(path).replaceAll('\\', '/')
      missing.push(basename(current))
      current = parent
    }
  }
}

/** A repository with a merged-and-clean lane worktree checkout. */
async function newRepositoryWithLane(): Promise<{ root: string; lane: string }> {
  const container = await newDirectory()
  const root = join(container, 'repo')
  await mkdir(root, { recursive: true })
  git(root, ['init', '-q', '-b', 'main'])
  git(root, ['config', 'user.email', 'test@example.invalid'])
  git(root, ['config', 'user.name', 'worktree host index'])
  execFileSync('git', ['commit', '-qm', 'fixture', '--allow-empty'], {
    cwd: root,
    stdio: 'ignore',
  })
  const lane = join(container, 'lane-one')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-one', lane])
  return { root, lane }
}

interface MockAgentServices {
  readonly agents: {
    list(): ReadonlyArray<{ readonly session: unknown; readonly status: string }>
    get(id: string): { readonly session: unknown; readonly status: string } | undefined
  }
  readonly workingDirectory: { get(session: unknown): string }
}

/** Mount the published entry over fake Host services, as Cordis inject would. */
function mountPlugin(services: MockAgentServices): {
  readonly routes: FetchRoute[]
  dispose(): void
} {
  const rootDisposers: Array<() => void> = []
  let injected: ((ctx: unknown) => void) | undefined
  const root = {
    get: () => undefined,
    effect: (callback: () => () => void) => {
      rootDisposers.push(callback())
      return () => undefined
    },
    inject: (_deps: readonly string[], callback: (ctx: unknown) => void) => {
      injected = callback
      return () => undefined
    },
  }
  entry.apply(root as never, {
    staleDays: 7,
    sweepAt: '04:00',
    autoRemove: 'managed',
    minIdleMinutes: 0,
  })
  if (injected === undefined) throw new Error('the plugin did not inject')
  const routes: FetchRoute[] = []
  const childDisposers: Array<() => void> = []
  const child = {
    get: (name: string) =>
      name === 'agents'
        ? services.agents
        : name === 'workingDirectory'
          ? services.workingDirectory
          : name === 'connection'
            ? {
                fetch: {
                  register: (route: FetchRoute) => {
                    routes.push(route)
                    return () => {
                      const index = routes.indexOf(route)
                      if (index !== -1) routes.splice(index, 1)
                    }
                  },
                },
              }
            : undefined,
    effect: (callback: () => () => void) => {
      const disposer = callback()
      childDisposers.push(disposer)
      return disposer
    },
    on: () => undefined,
  }
  injected(child)
  return {
    routes,
    dispose: () => {
      for (const disposer of childDisposers.splice(0)) disposer()
      for (const disposer of rootDisposers.splice(0)) disposer()
    },
  }
}

async function reports(primary: string): Promise<SweepReport[]> {
  const root = join(primary, '..', basename(primary) + '-reports')
  try {
    const parsed: SweepReport[] = []
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const directory = join(root, entry.name)
      for (const name of (await readdir(directory)).sort()) {
        parsed.push(JSON.parse(await readFile(join(directory, name), 'utf8')) as SweepReport)
      }
    }
    return parsed.sort((left, right) => left.at.localeCompare(right.at))
  } catch {
    return []
  }
}

function routeOf(routes: readonly FetchRoute[], path: string): FetchRoute {
  const route = routes.find((entry) => entry.path === path)
  if (route === undefined) throw new Error(`no route ${path}`)
  return route
}

/** Fetch the list payload of the fake live session. */
async function listOf(routes: readonly FetchRoute[]): Promise<ListPayload> {
  const response = await routeOf(routes, WORKTREES_ROUTE).fetch(
    new Request(`http://host${WORKTREES_ROUTE}?session=s1`),
  )
  if (response.status !== 200) {
    throw new Error(`the list route answered ${String(response.status)}: ${await response.text()}`)
  }
  return (await response.json()) as ListPayload
}

function checkout(path: string): WorktreeFacts['checkout'] {
  return {
    path,
    head: 'a'.repeat(40),
    branch: 'lane-test',
    detached: false,
    bare: false,
  }
}

function worktree(path: string): WorktreeFacts {
  return {
    deep: true,
    checkout: checkout(path),
    createdMs: Date.now() - 86_400_000,
    createdComplete: true,
    lastActivityMs: Date.now() - 86_400_000,
    activityComplete: true,
    changed: [],
    statusComplete: true,
    merged: true,
    unmerged: [],
    unmergedComplete: true,
    flagged: [],
    flaggedComplete: true,
    submodulePopulated: false,
    contains: [],
    nestedCheckouts: [],
    submoduleCheckouts: [],
    nestedComplete: true,
  }
}

/** The same row from a display read: no deep safety fact is known. */
function displayWorktree(path: string): WorktreeFacts {
  return {
    ...worktree(path),
    deep: false,
    flagged: [],
    flaggedComplete: false,
    ignored: [],
    ignoredComplete: false,
    nestedCheckouts: [],
    submoduleCheckouts: [],
    nestedComplete: false,
  }
}

function repository(
  primary: string,
  commonDir: string,
  worktrees: readonly WorktreeFacts[],
): RepositoryFacts {
  const stats = statSync(commonDir, { bigint: true })
  return {
    primary,
    commonDir,
    ...(stats.ino === 0n ? {} : { commonId: `${String(stats.dev)}:${String(stats.ino)}` }),
    base: 'main',
    baseCommit: 'b'.repeat(40),
    worktrees,
  }
}

function identityOf(primary: string, bare = false): RepositoryIdentity {
  const commonDir = bare ? primary : join(primary, '.git')
  mkdirSync(commonDir, { recursive: true })
  return { primary, commonDir, bare }
}

function repositoryHost(
  identity: RepositoryIdentity,
  facts: RepositoryFacts,
  extra: Partial<Parameters<typeof createWorktreeHost>[0]> = {},
): WorktreeHost {
  return createWorktreeHost({
    config: { staleDays: 7, sweepAt: '04:00', autoRemove: 'managed', minIdleMinutes: 0 },
    workspaceOf: () => identity.primary,
    readIdentity: async () => identity,
    readRepository: async () => facts,
    readCheckouts: async () => facts.worktrees.map((worktree) => worktree.checkout.path),
    liveAgentCount: async () => 0,
    remove: async () => undefined,
    reportRoot: join(identity.primary, '..', basename(identity.primary) + '-reports'),
    startSchedules: false,
    ...extra,
  })
}

describe('published Host entry', () => {
  it('projects the Config schema with defaults and rejects an unknown autoRemove', () => {
    const plain = (value: Record<string, unknown>): Record<string, unknown> =>
      Object.fromEntries(
        Object.entries(value).map(([key, field]) => [
          key,
          typeof field === 'object' && field !== null && 'get' in field
            ? (field as { get(): unknown }).get()
            : field,
        ]),
      )
    expect(plain(entry.Config({}))).toEqual(entry.DEFAULT_CONFIG)
    expect(plain(entry.Config({ staleDays: 3, autoRemove: 'all' }))).toEqual({
      staleDays: 3,
      sweepAt: '04:00',
      autoRemove: 'all',
      minIdleMinutes: 15,
    })
    expect(() => entry.Config({ autoRemove: 'sometimes' } as never)).toThrow(/autoRemove/u)
  })
})

describe('manual sweep enrollment', () => {
  it('uses the shared sweeper without arming a schedule until a live agent identifies', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      now: () => clock.now(),
      clock,
      catchUpDelayMs: 1_000,
      startSchedules: true,
    })
    try {
      const outcome = await host.routes.sweep(primary, 'manual')
      expect(outcome.status).toBe('ran')
      // The repository's shared sweeper is retained, but it is not a target for
      // automatic cleanup until an agent identifies it.
      expect(host.targetCount()).toBe(1)
      expect(host.scheduleCount()).toBe(0)
      expect(await reports(primary)).toHaveLength(1)
      await clock.advance(60_000)
      expect(await reports(primary)).toHaveLength(1)

      await host.identify(primary)
      expect(host.scheduleCount()).toBe(1)
      await clock.advance(1_000)
      await waitFor(async () => (await reports(primary)).length === 2, 'the catch-up report')
      expect((await reports(primary))[1]?.trigger).toBe('startup')
    } finally {
      host.dispose()
    }
  })

  it('runs one manual sweep per repository while it is in flight', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let first = true
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      readRepository: async () => {
        if (first) {
          first = false
          await gate
        }
        return repository(primary, identity.commonDir, [])
      },
    })
    try {
      const running = host.routes.sweep(primary, 'manual')
      await waitFor(() => !first, 'the first manual sweep to start')
      const repeated = await host.routes.sweep(primary, 'manual')
      expect(repeated.status).toBe('already-running')
      release()
      expect((await running).status).toBe('ran')
    } finally {
      host.dispose()
    }
  })
})

describe('report root', () => {
  it('includes the repository filesystem identity in the workspace id', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []))
    try {
      await host.identify(primary)
      const overview = await host.routes.views.overview(primary)
      const id = overview.workspaces[0]?.id
      if (id === undefined) throw new Error('the workspace is not enrolled')
      // A replacement repository at the same pathname must not inherit the id.
      expect(id).not.toBe(workspaceId(identity.commonDir))
    } finally {
      host.dispose()
    }
  })

  it('stores a bare repository report in the machine-local state root', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary, true)
    const host = repositoryHost(identity, {
      primary,
      commonDir: primary,
      worktrees: [],
    })
    try {
      const outcome = await host.routes.sweep(primary, 'manual')
      expect(outcome.status).toBe('ran')
      if (outcome.status === 'ran') expect(outcome.reportError).toBeUndefined()
      expect(await reports(primary)).toHaveLength(1)
      const payload = await host.routes.reports(primary)
      expect(payload.reports).toHaveLength(1)
      expect(payload.failure).toBeUndefined()
    } finally {
      host.dispose()
    }
  })

  it('returns the retained write failure when the repository identity is unreadable', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const facts = repository(primary, identity.commonDir, [])
    // A regular file where the store root must be makes the write fail.
    await writeFile(
      join(primary, '..', basename(primary) + '-reports'),
      'not a directory\n',
      'utf8',
    )
    let identityReadable = true
    const host = repositoryHost(identity, facts, {
      readIdentity: async () => {
        if (!identityReadable) throw new Error('the repository is unreadable')
        return identity
      },
    })
    try {
      const sweep = await host.routes.sweep(primary, 'manual')
      expect(sweep.status).toBe('ran')
      if (sweep.status === 'ran') expect(sweep.reportError).toBeDefined()
      const overview = await host.routes.views.overview(primary)
      const id = overview.workspaces[0]?.id
      if (id === undefined) throw new Error('the workspace is not enrolled')
      identityReadable = false
      const route = createWorktreeRoutes(host.routes).find(
        (candidate) => candidate.path === WORKTREE_REPORTS_ROUTE,
      )
      if (route === undefined) throw new Error('no reports route')
      const response = await route.fetch(
        new Request(`http://host${WORKTREE_REPORTS_ROUTE}?workspace=${id}`),
      )
      expect(response.status).toBe(200)
      const payload = (await response.json()) as ReportsPayload
      expect(payload.reports).toEqual([])
      expect(payload.failure?.message).toContain('report')
    } finally {
      host.dispose()
    }
  })
})

describe('candidate refresh', () => {
  it('reports a Git failure instead of a vanished worktree', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const lane = join(primary, '..', 'lane-one')
    const refusing: GitRunner = async () => {
      throw new Error('fatal: the inventory read was refused')
    }
    const host = repositoryHost(
      identity,
      repository(primary, identity.commonDir, [worktree(lane)]),
      { runGit: refusing },
    )
    try {
      const outcome = await host.routes.sweep(primary, 'manual')
      if (outcome.status !== 'ran') throw new Error('expected a sweep')
      expect(outcome.report.failed).toHaveLength(1)
      expect(outcome.report.failed[0]?.error).toContain('inventory read was refused')
      expect(outcome.report.kept).toEqual([])
    } finally {
      host.dispose()
    }
  })

  it('keeps a candidate whose registration changes during the read', {
    timeout: 120_000,
  }, async () => {
    const { root, lane } = await newRepositoryWithLane()
    // The planning read uses the default runner; the candidate read is the
    // recorded one: before, after, last. The post-facts read is the 2nd.
    const finalList = 2
    let lists = 0
    let mutated = false
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'list') {
        lists += 1
        if (lists === finalList) {
          mutated = true
          execFileSync('git', ['commit', '-qm', 'changed during the read', '--allow-empty'], {
            cwd: lane,
            stdio: 'ignore',
          })
        }
      }
      return defaultGitRunner(args, cwd, options)
    }
    const host = createWorktreeHost({
      config: { staleDays: 7, sweepAt: '04:00', autoRemove: 'managed', minIdleMinutes: 0 },
      workspaceOf: () => root,
      readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
      readRepository: (workspace) => readRepository(workspace),
      liveAgentCount: async () => 0,
      remove: async () => {
        throw new Error('a changed registration must never be removed')
      },
      runGit: recording,
      reportRoot: join(root, '..', basename(root) + '-reports'),
      startSchedules: false,
    })
    try {
      const outcome = await host.routes.sweep(root, 'manual')
      expect(mutated).toBe(true)
      if (outcome.status !== 'ran') throw new Error('expected a sweep')
      expect(outcome.report.removed).toEqual([])
      expect(outcome.report.kept.some((row) => row.reason.includes('registration changed'))).toBe(
        true,
      )
    } finally {
      host.dispose()
    }
  })

  it('starts no removal when the host is disposed during the inventory', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const lane = join(primary, '..', 'lane-one')
    const removals: string[] = []
    let inventoryStarted = false
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      readRepository: async () => {
        inventoryStarted = true
        await gate
        return repository(primary, identity.commonDir, [worktree(lane)])
      },
      remove: async (_primary, path) => {
        removals.push(path)
      },
    })
    const sweeping = host.routes.sweep(primary, 'manual')
    await waitFor(() => inventoryStarted, 'the inventory read')
    host.dispose()
    release()
    const outcome = await sweeping
    expect(outcome.status).toBe('ran')
    expect(removals).toEqual([])
  })

  it('never serves a destructive candidate read from the cached facts', {
    timeout: 120_000,
  }, async () => {
    const { root, lane } = await newRepositoryWithLane()
    let fullReads = 0
    const host = createWorktreeHost({
      config: { staleDays: 7, sweepAt: '04:00', autoRemove: 'managed', minIdleMinutes: 0 },
      workspaceOf: () => root,
      readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
      readRepository: async (workspace, depth) => {
        fullReads += 1
        return readRepository(workspace, { readDepth: depth })
      },
      liveAgentCount: async () => 0,
      remove: async () => undefined,
      reportRoot: join(root, '..', basename(root) + '-reports'),
      startSchedules: false,
    })
    try {
      await host.routes.readRepository(root)
      await host.routes.readRepository(root)
      expect(fullReads).toBe(1)
      // The cached facts still list the checkout; the destructive read does not.
      git(root, ['worktree', 'remove', '--force', lane])
      await expect(host.routes.readCandidate(root, lane)).resolves.toBeUndefined()
    } finally {
      host.dispose()
    }
  })
})

describe('live-agent revalidation', () => {
  it('keeps a lane when a turn starts during an unrelated workspace lookup', async () => {
    const { root, lane } = await newRepositoryWithLane()
    const unrelated = (await newRepositoryWithLane()).root
    let lists = 0
    const services: MockAgentServices = {
      agents: {
        list: () => {
          lists += 1
          // Call 1 is discovery at mount and call 2 is the sweep's planning read.
          if (lists <= 2) return []
          const unrelatedAgent = { session: { id: 'unrelated' }, status: 'running' }
          if (lists === 3) return [unrelatedAgent]
          return [unrelatedAgent, { session: { id: 'local' }, status: 'running' }]
        },
        get: (id) => (id === 's1' ? { session: { id: 's1' }, status: 'idle' } : undefined),
      },
      workingDirectory: {
        get: (session) => {
          const id = (session as { id?: string }).id
          if (id === 's1' || id === 'local') return root
          if (id === 'unrelated') return unrelated
          throw new Error('the session is not known')
        },
      },
    }
    const plugin = mountPlugin(services)
    try {
      const route = plugin.routes.find((candidate) => candidate.path === WORKTREE_SWEEP_ROUTE)
      if (route === undefined) throw new Error('the sweep route is missing')
      const response = await route.fetch(
        new Request('http://host/sweep', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ session: 's1' }),
        }),
      )
      expect(response.status).toBe(200)
      const payload = (await response.json()) as { report: SweepReport }
      expect(payload.report.removed).toEqual([])
      expect(payload.report.kept.some((row) => row.status === 'in use')).toBe(true)
      expect(git(root, ['worktree', 'list', '--porcelain'])).toContain(gitPath(lane))
    } finally {
      plugin.dispose()
    }
  })

  it('keeps a lane for a session that appears after the live-agent snapshot', async () => {
    const { root, lane } = await newRepositoryWithLane()
    const unrelated = (await newRepositoryWithLane()).root
    let lists = 0
    const services: MockAgentServices = {
      agents: {
        list: () => {
          lists += 1
          if (lists <= 2) return []
          const unrelatedAgent = { session: { id: 'unrelated' }, status: 'running' }
          if (lists === 3) return [unrelatedAgent]
          // A turn starts after the membership snapshot was taken. The final
          // synchronous check must count it although it has no membership yet.
          return [unrelatedAgent, { session: { id: 'probe' }, status: 'running' }]
        },
        get: (id) => (id === 's1' ? { session: { id: 's1' }, status: 'idle' } : undefined),
      },
      workingDirectory: {
        get: (session) => {
          const id = (session as { id?: string }).id
          if (id === 's1') return root
          if (id === 'unrelated' || id === 'probe') return unrelated
          throw new Error('the session is not known')
        },
      },
    }
    const plugin = mountPlugin(services)
    try {
      const route = plugin.routes.find((candidate) => candidate.path === WORKTREE_SWEEP_ROUTE)
      if (route === undefined) throw new Error('the sweep route is missing')
      const response = await route.fetch(
        new Request('http://host/sweep', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ session: 's1' }),
        }),
      )
      expect(response.status).toBe(200)
      const payload = (await response.json()) as { report: SweepReport }
      expect(payload.report.removed).toEqual([])
      expect(payload.report.kept.some((row) => row.status === 'in use')).toBe(true)
      expect(git(root, ['worktree', 'list', '--porcelain'])).toContain(gitPath(lane))
    } finally {
      plugin.dispose()
    }
  })
  it('reuses a clearance until the running set or a session directory changes', async () => {
    const { root } = await newRepositoryWithLane()
    const other = (await newRepositoryWithLane()).root
    let awayDirectory = other
    let awayReads = 0
    const away = { session: { id: 'away' }, status: 'running' }
    const services: MockAgentServices = {
      agents: {
        list: () => [away],
        get: (id) => (id === 's1' ? { session: { id: 's1' }, status: 'idle' } : undefined),
      },
      workingDirectory: {
        get: (session) => {
          const id = (session as { id?: string }).id
          if (id === 's1') return root
          if (id === 'away') {
            awayReads += 1
            return awayDirectory
          }
          throw new Error('the session is not known')
        },
      },
    }
    const plugin = mountPlugin(services)
    try {
      expect((await listOf(plugin.routes)).repo.liveAgents).toBe(0)
      const afterFirst = awayReads
      // The membership lookup plus the synchronous final check.
      expect(afterFirst).toBe(3)
      // The running set is unchanged, so the warm request re-checks the known
      // directory once and performs no second membership lookup.
      expect((await listOf(plugin.routes)).repo.liveAgents).toBe(0)
      expect(awayReads - afterFirst).toBe(1)
      // A cleared session that moved into this workspace counts again without
      // waiting for a fresh membership snapshot.
      awayDirectory = root
      expect((await listOf(plugin.routes)).repo.liveAgents).toBe(1)
    } finally {
      plugin.dispose()
    }
  })
})

describe('retained target', () => {
  it('verifies the primary identity before resuming a schedule', async () => {
    const primary = await newDirectory()
    let identity = identityOf(primary)
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      readIdentity: async () => identity,
      now: () => clock.now(),
      clock,
      catchUpDelayMs: 1_000,
      startSchedules: true,
    })
    try {
      await host.identify(primary)
      expect(host.scheduleCount()).toBe(1)
      host.pause()
      identity = { ...identityOf(primary), commonDir: join(primary, '.other') }
      await host.resume()
      expect(host.targetCount()).toBe(0)
      expect(host.scheduleCount()).toBe(0)
      await clock.advance(2_000)
      expect(await reports(primary)).toEqual([])
    } finally {
      host.dispose()
    }
  })

  it('keeps a target and its catch-up state when the identifying checkout is gone', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const sessionDirectory = join(primary, '..', 'lane-one')
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    let sessionResolvable = true
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      readIdentity: async (workspace) => {
        if (!sessionResolvable && workspace !== primary) {
          throw new Error('the session checkout is gone')
        }
        return identity
      },
      now: () => clock.now(),
      clock,
      catchUpDelayMs: 1_000,
      startSchedules: true,
    })
    try {
      await host.identify(sessionDirectory)
      expect(host.targetCount()).toBe(1)
      await clock.advance(1_000)
      await waitFor(async () => (await reports(primary)).length === 1, 'the startup report')
      expect((await reports(primary))[0]?.trigger).toBe('startup')
      // The provider replacement cannot resolve the original session path.
      sessionResolvable = false
      host.pause()
      expect(clock.timers).toEqual([])
      await host.resume()
      expect(host.targetCount()).toBe(1)
      expect(host.scheduleCount()).toBe(1)
      expect(clock.timers).toHaveLength(1)
      // The completed catch-up is not repeated; only the daily timer is armed.
      await clock.advance(2_000)
      expect(await reports(primary)).toHaveLength(1)
    } finally {
      host.dispose()
    }
  })

  it('retains a discovery that finishes after its provider disappears', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      readIdentity: async () => {
        await gate
        return identity
      },
      now: () => clock.now(),
      clock,
      catchUpDelayMs: 1_000,
      startSchedules: true,
    })
    try {
      const discovering = host.identify(primary)
      // The provider disappears while the identity lookup is still pending.
      host.pause()
      release()
      await discovering
      expect(host.targetCount()).toBe(1)
      expect(host.scheduleCount()).toBe(0)
      expect(clock.timers).toEqual([])
      // A replacement verifies the retained identity, then arms the catch-up.
      await host.resume()
      expect(host.scheduleCount()).toBe(1)
      expect(clock.timers).toHaveLength(1)
      await clock.advance(1_000)
      await waitFor(async () => (await reports(primary)).length === 1, 'the startup report')
      expect((await reports(primary))[0]?.trigger).toBe('startup')
    } finally {
      host.dispose()
    }
  })

  it('refuses an inventory-error report when the primary path holds another repository', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    let current = identity
    let inventoryFails = false
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      readIdentity: async () => current,
      readRepository: async () => {
        if (inventoryFails) throw new Error('the inventory was refused')
        return repository(primary, identity.commonDir, [])
      },
      now: () => clock.now(),
      clock,
      catchUpDelayMs: 1_000,
      startSchedules: true,
    })
    try {
      await host.identify(primary)
      expect(host.scheduleCount()).toBe(1)
      // Another repository now occupies the same primary pathname.
      current = { ...identity, commonDir: join(primary, '..', 'other.git') }
      inventoryFails = true
      const catchUp = clock.timers.shift()
      if (catchUp === undefined) throw new Error('the catch-up timer was not armed')
      catchUp.callback()
      await waitFor(() => clock.timers.length === 1, 'the failed sweep to settle')
      // The retained store refused the inventory-error report.
      expect(await reports(primary)).toEqual([])
    } finally {
      host.dispose()
    }
  })

  it('keeps one target and one timer for two concurrent identifications', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const nested = join(primary, 'packages', 'nested')
    await mkdir(nested, { recursive: true })
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      now: () => clock.now(),
      clock,
      catchUpDelayMs: 1_000,
      startSchedules: true,
    })
    try {
      // Both discoveries resolve the same common directory while the other is
      // still enrolling: the target and its one catch-up timer must not double.
      await Promise.all([host.identify(primary), host.identify(nested)])
      expect(host.targetCount()).toBe(1)
      expect(host.scheduleCount()).toBe(1)
      expect(clock.timers).toHaveLength(1)
      host.pause()
      expect(clock.timers).toEqual([])
    } finally {
      host.dispose()
    }
  })

  it('never removes when a repository identity is unprovable', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const lane = join(primary, '..', 'lane-one')
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    const removed: string[] = []
    const host = repositoryHost(
      identity,
      repository(primary, identity.commonDir, [worktree(lane)]),
      {
        readIdentity: async () => identity,
        filesystemId: async () => undefined,
        remove: async (_primary, path) => {
          removed.push(path)
        },
        now: () => clock.now(),
        clock,
        catchUpDelayMs: 1_000,
        startSchedules: true,
      },
    )
    try {
      await host.identify(primary)
      expect(host.targetCount()).toBe(1)
      // The scheduled catch-up cannot prove the repository identity, so it
      // reports a failed read and never reaches the remover.
      await clock.advance(1_000)
      await waitFor(() => clock.timers.length === 1, 'the unprovable sweep to settle')
      expect(removed).toEqual([])
      const routes = createWorktreeRoutes(host.routes)
      const listed = await routeOf(routes, WORKTREES_ROUTE).fetch(
        new Request(`http://host${WORKTREES_ROUTE}?session=s1`),
      )
      expect(listed.status).toBe(200)
      const swept = await routeOf(routes, WORKTREE_SWEEP_ROUTE).fetch(
        new Request(`http://host${WORKTREE_SWEEP_ROUTE}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ session: 's1' }),
        }),
      )
      expect(swept.status).toBe(500)
      expect(removed).toEqual([])
    } finally {
      host.dispose()
    }
  })
})

describe('cached inventory', () => {
  it('hides a prunable registration from the cold list', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const lane = join(primary, '..', 'lane-prunable-cold')
    const prunable: WorktreeFacts = {
      ...displayWorktree(lane),
      checkout: { ...checkout(lane), prunable: 'gitdir file points to non-existent location' },
    }
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      readRepository: async () => repository(primary, identity.commonDir, [prunable]),
    })
    const routes = createWorktreeRoutes(host.routes)
    try {
      // The first list answers from the display read alone, where the prunable
      // registration is a sweep-plan row and never a published checkout.
      const listed = await listOf(routes)
      expect(listed.cache.deepAt).toBeNull()
      expect(listed.worktrees.some((row) => row.path === lane)).toBe(false)
    } finally {
      host.dispose()
    }
  })

  it('keeps a display-detected edit over an older deep row', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const lane = join(primary, '..', 'lane-stale-deep')
    const clock = new FakeClock(Date.now() + 60_000)
    let displayReads = 0
    const host = repositoryHost(
      identity,
      repository(primary, identity.commonDir, [worktree(lane)]),
      {
        now: () => clock.now(),
        readRepository: async (_workspace, depth) => {
          if (depth === 'display') {
            displayReads += 1
            const row = displayWorktree(lane)
            // The first display read predates the edit; the refresh after 31 s
            // has already detected it.
            return repository(primary, identity.commonDir, [
              displayReads === 1
                ? row
                : {
                    ...row,
                    changed: [{ path: 'edited.txt', code: 'M', untracked: false }],
                  },
            ])
          }
          return repository(primary, identity.commonDir, [worktree(lane)])
        },
      },
    )
    const routes = createWorktreeRoutes(host.routes)
    try {
      await listOf(routes)
      await waitFor(async () => (await listOf(routes)).cache.deepAt !== null, 'the deep snapshot')
      // The deep snapshot is older than the display refresh this starts.
      await clock.advance(31_000)
      await listOf(routes)
      await waitFor(() => displayReads === 2, 'the display refresh')
      let row = (await listOf(routes)).worktrees.find((entry) => entry.path === lane)
      await waitFor(async () => {
        row = (await listOf(routes)).worktrees.find((entry) => entry.path === lane)
        return row?.changedFiles === 1
      }, 'the detected edit')
      expect(row?.deep).toBe(true)
    } finally {
      host.dispose()
    }
  })

  it('never merges a deep snapshot from another base or without deep facts', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const lane = join(primary, '..', 'lane-merge-guard')
    const clock = new FakeClock(Date.now() + 60_000)
    const displayRow: WorktreeFacts = {
      ...displayWorktree(lane),
      changed: [{ path: 'edited.txt', code: 'M', untracked: false }],
    }
    const displayFacts = (): RepositoryFacts =>
      repository(primary, identity.commonDir, [displayRow])
    let deepFacts = repository(primary, identity.commonDir, [worktree(lane)])
    let fullReads = 0
    let release = (): void => undefined
    let gate = new Promise<void>((settle) => {
      release = settle
    })
    const host = repositoryHost(identity, displayFacts(), {
      now: () => clock.now(),
      readRepository: async (_workspace, depth) => {
        if (depth === 'display') return displayFacts()
        fullReads += 1
        await gate
        return deepFacts
      },
    })
    const routes = createWorktreeRoutes(host.routes)
    const listed = async (): Promise<ListPayload> => listOf(routes)
    try {
      await listed()
      await waitFor(() => fullReads === 1, 'the first deep read')
      // Ancestry measured against another base cannot be merged onto this
      // display version: the deep row must not replace the display row.
      deepFacts = {
        ...repository(primary, identity.commonDir, [worktree(lane)]),
        base: 'release',
        baseCommit: 'c'.repeat(40),
      }
      release()
      await waitFor(async () => (await listed()).cache.deepAt !== null, 'the first deep snapshot')
      let row = (await listed()).worktrees.find((entry) => entry.path === lane)
      expect(row?.deep).toBe(false)
      expect(row?.changedFiles).toBe(1)
      expect(row?.safe).toBe(false)

      const beforeDeep = (await listed()).cache.deepAt
      await clock.advance(300_001)
      gate = new Promise<void>((settle) => {
        release = settle
      })
      // A row without deep facts is a skipped read, not a replacement: the
      // display row keeps the edit the deep read never saw.
      deepFacts = repository(primary, identity.commonDir, [
        { ...displayWorktree(lane), changed: [] },
      ])
      await listed()
      await waitFor(() => fullReads === 2, 'the second deep read')
      release()
      await waitFor(
        async () => (await listed()).cache.deepAt !== beforeDeep,
        'the second deep snapshot',
      )
      row = (await listed()).worktrees.find((entry) => entry.path === lane)
      expect(row?.deep).toBe(false)
      expect(row?.changedFiles).toBe(1)
    } finally {
      host.dispose()
    }
  })

  // Two repositories plus two nested checkouts; the four-worker pool on a loaded host runs it past the global cap.
  it('clears a re-confirmed vanished path and keeps a still-absent one out', {
    timeout: 120_000,
  }, async () => {
    const a = await newRepositoryWithLane()
    const b = await newRepositoryWithLane()
    // Two linked checkouts of B live inside A's working tree.
    const returning = join(a.root, 'returning-lane')
    const absent = join(a.root, 'absent-lane')
    git(b.root, ['worktree', 'add', '-q', '-b', 'lane-returning', returning])
    git(b.root, ['worktree', 'add', '-q', '-b', 'lane-absent', absent])
    await writeFile(join(returning, 'r.txt'), 'r\n', 'utf8')
    await writeFile(join(absent, 'a.txt'), 'a\n', 'utf8')
    const returningNow = join(dirname(b.root), 'returning-now')
    const absentNow = join(dirname(b.root), 'absent-now')
    const clock = new FakeClock(Date.now() + 60_000)
    const host = createWorktreeHost({
      config: { staleDays: 7, sweepAt: '04:00', autoRemove: 'managed', minIdleMinutes: 0 },
      now: () => clock.now(),
      workspaceOf: () => undefined,
      readIdentity: async (workspace, onCheckouts) => {
        const checkouts = await listCheckouts(workspace)
        onCheckouts?.(checkouts)
        return resolveRepositoryIdentity(workspace, {}, checkouts)
      },
      readRepository: async (workspace, depth, expected, previousPaths) =>
        readRepository(workspace, {
          readDepth: depth,
          ...(expected === undefined
            ? {}
            : {
                expectCommonDir: expected.commonDir,
                ...(expected.commonId === undefined ? {} : { expectCommonId: expected.commonId }),
              }),
          ...(previousPaths === undefined ? {} : { excludeWalkPaths: previousPaths }),
        }),
      liveAgentCount: async () => 0,
      remove: async () => undefined,
      reportRoot: join(a.root, '..', basename(a.root) + '-reports'),
      startSchedules: false,
    })
    const inventory = (workspace: string) => host.routes.views.inventory(workspace)
    const rowAt = async (workspace: string, path: string) =>
      (await inventory(workspace)).facts.worktrees.find(
        (facts) => gitPath(facts.checkout.path) === gitPath(path),
      )
    try {
      await host.enroll(b.root)
      await inventory(a.root)
      await inventory(b.root)
      await waitFor(async () => (await inventory(a.root)).cache.deepAt !== null, 'the A deep read')
      await waitFor(async () => (await inventory(b.root)).cache.deepAt !== null, 'the B deep read')
      expect((await rowAt(a.root, a.root))?.deep).toBe(true)
      expect(await rowAt(b.root, returning)).toBeDefined()

      // Both checkouts vanish: an ordinary directory stays at one old path and
      // the other old path is removed entirely.
      git(b.root, ['worktree', 'move', returning, returningNow])
      await mkdir(returning, { recursive: true })
      await writeFile(join(returning, 'ordinary.txt'), 'x'.repeat(64), 'utf8')
      git(b.root, ['worktree', 'move', absent, absentNow])
      await rm(absent, { recursive: true, force: true })

      const beforeVanished = (await inventory(a.root)).cache.deepAt
      await clock.advance(300_001)
      await inventory(a.root)
      await waitFor(
        async () => (await inventory(a.root)).cache.deepAt !== beforeVanished,
        'the A deep read after the move',
      )
      // A directory left at a dropped path is a tombstone: it keeps A's deep
      // facts deferred until a newer registration re-confirms a working tree.
      expect((await rowAt(a.root, a.root))?.deep).toBe(false)

      // A working tree now exists at that path again: the tombstone is cleared,
      // A keeps its deep facts, and the row/measurement return.
      await rm(returning, { recursive: true, force: true })
      git(b.root, ['worktree', 'add', '-q', '-b', 'lane-returned', returning])

      const beforeReconfirmed = (await inventory(a.root)).cache.deepAt
      await clock.advance(300_001)
      await inventory(a.root)
      await waitFor(
        async () => (await inventory(a.root)).cache.deepAt !== beforeReconfirmed,
        'the A deep read after the re-registration',
      )
      expect((await rowAt(a.root, a.root))?.deep).toBe(true)
      await waitFor(async () => (await rowAt(b.root, absent)) === undefined, 'the dropped row')
      expect(await rowAt(b.root, returning)).toBeDefined()
      const measured = await host.routes.views.measure(b.root, true)
      const measuredPaths = [...measured.keys()].map((path) => gitPath(path))
      expect(measuredPaths).toContain(gitPath(returning))
      expect(measuredPaths).not.toContain(gitPath(absent))
    } finally {
      host.dispose()
    }
  })

  it('answers a cold list from one display read and keeps one deep refresh in flight', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const lane = join(primary, '..', 'lane-cached')
    // The builders date their rows from the wall clock, so the test clock must
    // not sit before them or every row falls inside the idle window.
    const clock = new FakeClock(Date.now() + 60_000)
    let displayReads = 0
    let fullReads = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const host = repositoryHost(
      identity,
      repository(primary, identity.commonDir, [worktree(lane)]),
      {
        now: () => clock.now(),
        readRepository: async (_workspace, depth) => {
          if (depth === 'display') {
            displayReads += 1
            return repository(primary, identity.commonDir, [displayWorktree(lane)])
          }
          fullReads += 1
          await gate
          return repository(primary, identity.commonDir, [worktree(lane)])
        },
      },
    )
    const routes = createWorktreeRoutes(host.routes)
    try {
      const first = await listOf(routes)
      expect(first.cache.state).toBe('cold')
      expect(first.cache.displayAt).not.toBeNull()
      expect(first.cache.deepAt).toBeNull()
      const display = first.worktrees.find((row) => row.path === lane)
      expect(display?.deep).toBe(false)
      expect(display?.safe).toBe(false)
      expect(display?.eligible).toBe(false)
      expect(display?.confirmable).toBe(false)

      await waitFor(() => fullReads === 1, 'the first deep refresh')
      const pending = await listOf(routes)
      expect(pending.cache.state).toBe('refreshing')
      expect(pending.cache.deepAt).toBeNull()
      expect(displayReads).toBe(1)
      expect(fullReads).toBe(1)

      release()
      await waitFor(async () => (await listOf(routes)).cache.state === 'fresh', 'the deep snapshot')
      const deep = await listOf(routes)
      expect(deep.cache.deepAt).not.toBeNull()
      expect(deep.worktrees.find((row) => row.path === lane)?.deep).toBe(true)
      expect(deep.worktrees.find((row) => row.path === lane)?.safe).toBe(true)
      expect(displayReads).toBe(1)
      expect(fullReads).toBe(1)

      // The reverse holds too: a stale display snapshot starts its own refresh
      // even while the deep snapshot is fresh.
      await clock.advance(31_000)
      const staleDisplay = await listOf(routes)
      expect(staleDisplay.cache.state).toBe('refreshing')
      expect(staleDisplay.cache.deepAt).toBe(deep.cache.deepAt)
    } finally {
      host.dispose()
    }
  })

  it('keeps the previous deep snapshot when a background refresh fails and logs it', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const lane = join(primary, '..', 'lane-failed')
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    let fail = false
    const errors: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map((arg) => String(arg)).join(' '))
    })
    const host = repositoryHost(
      identity,
      repository(primary, identity.commonDir, [worktree(lane)]),
      {
        now: () => clock.now(),
        readRepository: async (_workspace, depth) => {
          if (depth === 'full' && fail) throw new Error('the inventory was refused')
          return repository(primary, identity.commonDir, [
            depth === 'display' ? displayWorktree(lane) : worktree(lane),
          ])
        },
      },
    )
    const routes = createWorktreeRoutes(host.routes)
    try {
      await listOf(routes)
      await waitFor(
        async () => (await listOf(routes)).cache.deepAt !== null,
        'the first deep snapshot',
      )
      const warmed = await listOf(routes)
      const before = warmed.cache.deepAt
      const beforeDisplay = warmed.cache.displayAt
      expect(before).not.toBeNull()

      await clock.advance(300_000)
      fail = true
      const stale = await listOf(routes)
      expect(stale.cache.state).toBe('refreshing')
      expect(stale.cache.deepAt).toBe(before)
      expect(stale.worktrees.find((row) => row.path === lane)?.deep).toBe(true)

      await waitFor(
        () => errors.some((line) => line.includes('deep inventory refresh failed')),
        'the failed refresh log',
      )
      const afterwards = await listOf(routes)
      expect(afterwards.cache.displayAt).not.toBe(beforeDisplay)
      expect(afterwards.cache.deepAt).toBe(before)
      // A fresh display snapshot does not suppress the stale deep refresh.
      expect(afterwards.cache.state).toBe('refreshing')
      expect(afterwards.worktrees.find((row) => row.path === lane)?.deep).toBe(true)
    } finally {
      spy.mockRestore()
      host.dispose()
    }
  })

  it('clears the display and deep snapshots when the repository identity changes', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const lane = join(primary, '..', 'lane-replaced')
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    const base = repository(primary, identity.commonDir, [worktree(lane)])
    let currentId = base.commonId ?? 'first'
    const host = repositoryHost(identity, base, {
      now: () => clock.now(),
      filesystemId: async () => currentId,
      readRepository: async (_workspace, depth) => ({
        ...repository(primary, identity.commonDir, [
          depth === 'display' ? displayWorktree(lane) : worktree(lane),
        ]),
        commonId: currentId,
      }),
    })
    const routes = createWorktreeRoutes(host.routes)
    try {
      await listOf(routes)
      await waitFor(async () => (await listOf(routes)).cache.deepAt !== null, 'the deep snapshot')
      await host.identify(primary)
      await host.routes.views.measure(primary, true)
      expect(host.routes.views.cachedSizes(identity.commonDir, [lane]).size).toBe(1)

      // The same pathname now resolves to another repository object: the
      // retained target is replaced and every cache of it is dropped.
      currentId = 'replacement'
      await host.identify(primary)
      expect(host.routes.views.cachedSizes(identity.commonDir, [lane]).size).toBe(0)
      const cold = await listOf(routes)
      expect(cold.cache.state).toBe('cold')
      expect(cold.cache.deepAt).toBeNull()
      expect(cold.worktrees.find((row) => row.path === lane)?.deep).toBe(false)
    } finally {
      host.dispose()
    }
  })

  it('reuses the repository facts within the cache ttl and re-reads after it', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const lane = join(primary, '..', 'lane-cache-ttl')
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    let fullReads = 0
    const host = repositoryHost(
      identity,
      repository(primary, identity.commonDir, [worktree(lane)]),
      {
        now: () => clock.now(),
        readRepository: async (_workspace, depth) => {
          if (depth === 'full') fullReads += 1
          return repository(primary, identity.commonDir, [
            depth === 'display' ? displayWorktree(lane) : worktree(lane),
          ])
        },
      },
    )
    try {
      await host.routes.readRepository(primary)
      await host.routes.readRepository(primary)
      // Two read-only facts reads inside the ttl share one full-facts read.
      expect(fullReads).toBe(1)
      await clock.advance(30_000)
      await host.routes.readRepository(primary)
      // The ttl expiry forces a fresh read.
      expect(fullReads).toBe(2)
    } finally {
      host.dispose()
    }
  })

  it('clears the cached facts when the plugin removes a checkout', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const lane = join(primary, '..', 'lane-cache-removed')
    let fullReads = 0
    const removed: string[] = []
    const host = repositoryHost(
      identity,
      repository(primary, identity.commonDir, [worktree(lane)]),
      {
        readRepository: async () => {
          fullReads += 1
          return repository(primary, identity.commonDir, [worktree(lane)])
        },
        remove: async (_primary, path) => {
          removed.push(path)
        },
      },
    )
    try {
      await host.routes.readRepository(primary)
      await host.routes.readRepository(primary)
      expect(fullReads).toBe(1)
      await host.routes.remove(primary, lane, false)
      expect(removed).toEqual([lane])
      await host.routes.readRepository(primary)
      // The removal cleared the entry: the read after it is never served stale.
      expect(fullReads).toBe(2)
    } finally {
      host.dispose()
    }
  })
})
