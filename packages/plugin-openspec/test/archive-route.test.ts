import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { listMock, archiveMock, rowsMock, activeRowsMock, capabilitiesMock, execFileMock } =
  vi.hoisted(() => ({
    listMock: vi.fn(),
    archiveMock: vi.fn(),
    rowsMock: vi.fn(),
    activeRowsMock: vi.fn(),
    capabilitiesMock: vi.fn(),
    execFileMock: vi.fn(),
  }))

vi.mock('node:child_process', () => ({ spawn: vi.fn(), execFile: execFileMock }))

// The route's host-side effects are replaced: the CLI runner and every read are
// faked, so no process and no real OpenSpec root are needed.
vi.mock('../src/host/change-list.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/host/change-list.ts')>()
  return {
    ...actual,
    listWorkspaceChanges: listMock,
    archiveWorkspaceChange: archiveMock,
    readWorkspaceChangeRows: rowsMock,
    readActiveWorkspaceRows: activeRowsMock,
    listWorkspaceCapabilities: capabilitiesMock,
  }
})

import {
  ARCHIVE_ROUTE,
  CHANGES_ROUTE,
  canonicalWorkspace,
  registerChangeRoute,
  SPECS_ROUTE,
  workspaceIdentity,
} from '../src/host/index.ts'
import { testContextStatus, testRuntime } from './helpers/runtime.ts'

interface FetchRoute {
  readonly path: string
  readonly methods: readonly string[]
  readonly requestBody: string
  fetch(request: Request): Promise<Response>
}

interface GateDecision {
  readonly ok: true
}

interface Gate {
  authorizeAndCheck(
    workspace: string,
    change: string,
  ): Promise<GateDecision | { readonly ok: false; readonly reason: string }>
}

interface Harness {
  readonly route: FetchRoute
  readonly routes: Map<string, FetchRoute>
  readonly gateCalls: Array<{ workspace: string; change: string }>
}

interface CliRowFixture {
  readonly name: string
  readonly completedTasks: number
  readonly totalTasks: number
  readonly archived?: boolean
}

/** The CLI membership rows the route reads and shares. */
function rowsOf(
  changes: readonly CliRowFixture[],
  archived: readonly CliRowFixture[] = [],
): {
  changes: Array<Record<string, unknown>>
  archived: Array<Record<string, unknown>>
} {
  const row = (entry: CliRowFixture, familyArchived: boolean) => ({
    ...entry,
    status: entry.completedTasks === entry.totalTasks ? 'complete' : 'in-progress',
    modified: null,
    archived: familyArchived,
  })
  return {
    changes: changes.map((entry) => row(entry, false)),
    archived: archived.map((entry) => row(entry, true)),
  }
}

function listOf(
  changes: Array<{ name: string; completedTasks: number; totalTasks: number }>,
  archived: Array<{ name: string }> = [],
): unknown {
  const rows = changes.map((row) => ({
    ...row,
    status: row.completedTasks === row.totalTasks ? 'complete' : 'in-progress',
    modified: null,
    archived: false,
    phase: row.completedTasks === row.totalTasks ? 'complete' : 'applying',
    archivedAt: null,
    summary: null,
    requirementCount: 0,
    deltaCapabilities: [],
    commit: null,
    presence: { proposal: true, design: true, tasks: true, specs: 0 },
  }))
  return {
    changes: rows,
    archived: archived.map((row) => ({
      ...row,
      completedTasks: row.name.includes('add-auth') ? 2 : 0,
      totalTasks: 2,
      status: 'complete',
      modified: null,
      archived: true,
      phase: 'archived',
      archivedAt: '2026-11-11',
      summary: null,
      requirementCount: 0,
      deltaCapabilities: [],
      commit: null,
      presence: { proposal: true, design: true, tasks: true, specs: 0 },
    })),
    counts: { active: rows.length, archived: archived.length, capabilities: 0 },
  }
}

function harness(workspaces: ReadonlyMap<string, string>, gate?: Gate): Harness {
  const routes = new Map<string, FetchRoute>()
  const gateCalls: Array<{ workspace: string; change: string }> = []
  const services: Record<string, unknown> = {
    connection: {
      fetch: {
        register(value: FetchRoute) {
          routes.set(value.path, value)
          return () => {
            routes.delete(value.path)
          }
        },
      },
    },
    agents: {
      get(id: string) {
        const directory = workspaces.get(id)
        return directory === undefined ? undefined : { session: { directory } }
      },
    },
    workingDirectory: {
      get(session: { directory: string }) {
        return session.directory
      },
    },
  }
  if (gate !== undefined) {
    services.workflowsArchiveGate = {
      authorizeAndCheck: (workspace: string, change: string) => {
        gateCalls.push({ workspace, change })
        return gate.authorizeAndCheck(workspace, change)
      },
    }
  }
  const ctx = {
    get(name: string) {
      return services[name]
    },
    effect(callback: () => () => void) {
      return callback()
    },
  }
  registerChangeRoute(ctx as never, testRuntime(), testContextStatus)
  const route = routes.get(ARCHIVE_ROUTE)
  if (route === undefined) throw new Error('archive route not registered')
  return { route, routes, gateCalls }
}

const temporary: string[] = []

/** A real workspace directory: the route confirms and canonicalizes it. */
function workspace(): string {
  const directory = mkdtempSync(join(tmpdir(), 'openspec-archive-'))
  mkdirSync(join(directory, 'openspec'))
  temporary.push(directory)
  return directory
}

/** One GET request through the registered route. */
function getRoute(target: Harness, path: string, query: string): Promise<Response> {
  const route = target.routes.get(path)
  if (route === undefined) throw new Error(`route ${path} not registered`)
  return route.fetch(new Request(`http://localhost${path}${query}`, { method: 'GET' }))
}

function archiveRequest(body: unknown): Request {
  return new Request(`http://localhost${ARCHIVE_ROUTE}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function bodyOf(response: Response): Promise<Record<string, unknown>> {
  return response.json().then((body: Record<string, unknown>) => {
    const { runtime: _runtime, context: _context, workflows: _workflows, ...rest } = body
    return rest
  })
}

afterEach(() => {
  listMock.mockReset()
  archiveMock.mockReset()
  rowsMock.mockReset()
  activeRowsMock.mockReset()
  capabilitiesMock.mockReset()
  execFileMock.mockReset()
  capabilitiesMock.mockResolvedValue([])
  activeRowsMock.mockResolvedValue([])
  execFileMock.mockImplementation(
    (_file: string, _args: string[], _options: unknown, callback: (error: Error) => void) => {
      callback(new Error('not a git repository'))
    },
  )
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('openspec archive route', () => {
  it('registers a POST route on the carrier-neutral fetch registry', () => {
    const target = harness(new Map())
    expect(target.route).toMatchObject({
      path: ARCHIVE_ROUTE,
      methods: ['POST'],
      requestBody: 'buffered',
    })
  })

  it('archives a complete change after the engine gate allows and returns the new archived name', async () => {
    const cwd = workspace()
    rowsMock
      .mockResolvedValueOnce(rowsOf([{ name: 'add-auth', completedTasks: 2, totalTasks: 2 }]))
      .mockResolvedValueOnce(
        rowsOf([], [{ name: '2026-11-11-add-auth', completedTasks: 2, totalTasks: 2 }]),
      )
    archiveMock.mockResolvedValue(undefined)
    const gate: Gate = { authorizeAndCheck: async () => ({ ok: true }) }
    const target = harness(new Map([['s1', cwd]]), gate)
    const response = await target.route.fetch(
      archiveRequest({
        session: 's1',
        name: 'add-auth',
        workspace: workspaceIdentity(canonicalWorkspace(cwd)),
      }),
    )
    expect(response.status).toBe(200)
    expect(await bodyOf(response)).toEqual({
      ok: true,
      name: '2026-11-11-add-auth',
      version: 1,
    })
    expect(target.gateCalls).toEqual([{ workspace: canonicalWorkspace(cwd), change: 'add-auth' }])
    expect(archiveMock).toHaveBeenCalledWith(canonicalWorkspace(cwd), 'add-auth')
    expect(rowsMock).toHaveBeenCalledTimes(2)
  })

  it('returns the newly added row when a same-name change is already archived', async () => {
    const cwd = workspace()
    const old = { name: '2026-10-27-add-auth', completedTasks: 2, totalTasks: 2, archived: true }
    rowsMock
      .mockResolvedValueOnce(
        rowsOf([{ name: 'add-auth', completedTasks: 2, totalTasks: 2 }], [old]),
      )
      .mockResolvedValueOnce(
        rowsOf([], [old, { name: '2026-11-11-add-auth', completedTasks: 2, totalTasks: 2 }]),
      )
    archiveMock.mockResolvedValue(undefined)
    const target = harness(new Map([['s1', cwd]]))
    const response = await target.route.fetch(archiveRequest({ session: 's1', name: 'add-auth' }))
    expect(response.status).toBe(200)
    expect(await bodyOf(response)).toEqual({
      ok: true,
      name: '2026-11-11-add-auth',
      version: 1,
    })
  })

  it('invalidates the workspace reads after a completed archive', async () => {
    const cwd = workspace()
    listMock
      .mockResolvedValueOnce(listOf([{ name: 'add-auth', completedTasks: 2, totalTasks: 2 }]))
      .mockResolvedValueOnce(listOf([], [{ name: '2026-11-11-add-auth' }]))
    rowsMock
      .mockResolvedValueOnce(rowsOf([{ name: 'add-auth', completedTasks: 2, totalTasks: 2 }]))
      .mockResolvedValueOnce(rowsOf([{ name: 'add-auth', completedTasks: 2, totalTasks: 2 }]))
      .mockResolvedValueOnce(
        rowsOf([], [{ name: '2026-11-11-add-auth', completedTasks: 2, totalTasks: 2 }]),
      )
      .mockResolvedValueOnce(
        rowsOf([], [{ name: '2026-11-11-add-auth', completedTasks: 2, totalTasks: 2 }]),
      )
    archiveMock.mockResolvedValue(undefined)
    const target = harness(new Map([['s1', cwd]]))

    const warm = await getRoute(target, CHANGES_ROUTE, '?session=s1')
    expect(warm.status).toBe(200)
    await warm.json()
    const stored = await getRoute(target, CHANGES_ROUTE, '?session=s1')
    expect(stored.status).toBe(200)
    await stored.json()
    expect(listMock).toHaveBeenCalledTimes(1)

    const archived = await target.route.fetch(archiveRequest({ session: 's1', name: 'add-auth' }))
    expect(archived.status).toBe(200)
    expect(await bodyOf(archived)).toEqual({
      ok: true,
      name: '2026-11-11-add-auth',
      version: 1,
    })

    // The completed archive advanced the workspace version, so this read is fresh.
    const after = await getRoute(target, CHANGES_ROUTE, '?session=s1')
    expect(after.status).toBe(200)
    const body = (await after.json()) as {
      changes: unknown[]
      archived: Array<{ name: string }>
    }
    expect(body.changes).toEqual([])
    expect(body.archived.map((row) => row.name)).toEqual(['2026-11-11-add-auth'])
    expect(listMock).toHaveBeenCalledTimes(2)
    // The archive's confirmation read is the current version, so the list after
    // it reuses that membership instead of starting a fourth CLI read.
    expect(rowsMock).toHaveBeenCalledTimes(3)
  })

  it('reports success without an address when the confirmation read fails', async () => {
    const cwd = workspace()
    rowsMock
      .mockResolvedValueOnce(rowsOf([{ name: 'add-auth', completedTasks: 2, totalTasks: 2 }]))
      .mockRejectedValueOnce(new Error('the confirmation list failed'))
      .mockResolvedValue(rowsOf([], []))
    archiveMock.mockResolvedValue(undefined)
    const target = harness(new Map([['s1', cwd]]))
    const response = await target.route.fetch(archiveRequest({ session: 's1', name: 'add-auth' }))
    expect(response.status).toBe(200)
    expect(await bodyOf(response)).toEqual({ ok: true, version: 1 })
    // The success still invalidated the workspace reads.
    const after = await getRoute(target, CHANGES_ROUTE, '?session=s1&active=1')
    expect(after.status).toBe(200)
    expect(activeRowsMock).toHaveBeenCalledTimes(1)
  })

  it('refuses an incomplete change without calling the gate or the CLI', async () => {
    const cwd = workspace()
    rowsMock.mockResolvedValueOnce(rowsOf([{ name: 'add-auth', completedTasks: 1, totalTasks: 2 }]))
    const gate: Gate = { authorizeAndCheck: async () => ({ ok: true }) }
    const target = harness(new Map([['s1', cwd]]), gate)
    const response = await target.route.fetch(archiveRequest({ session: 's1', name: 'add-auth' }))
    expect(response.status).toBe(409)
    expect(String((await bodyOf(response)).error)).toMatch(/not complete/u)
    expect(target.gateCalls).toEqual([])
    expect(archiveMock).not.toHaveBeenCalled()
  })

  it('returns the gate refusal and archives nothing', async () => {
    const cwd = workspace()
    rowsMock.mockResolvedValueOnce(rowsOf([{ name: 'add-auth', completedTasks: 2, totalTasks: 2 }]))
    const reason =
      'the archive of "add-auth" is refused: the current whole-spec PASS record is stale'
    const gate: Gate = { authorizeAndCheck: async () => ({ ok: false, reason }) }
    const target = harness(new Map([['s1', cwd]]), gate)
    const response = await target.route.fetch(archiveRequest({ session: 's1', name: 'add-auth' }))
    expect(response.status).toBe(409)
    expect((await bodyOf(response)).error).toBe(reason)
    expect(archiveMock).not.toHaveBeenCalled()
  })

  it('fails closed on a malformed rollback journal even without the engine gate', async () => {
    const cwd = workspace()
    const journalDir = join(cwd, '.dsh', 'workflows')
    mkdirSync(journalDir, { recursive: true })
    writeFileSync(
      join(journalDir, 'pending-publications.json'),
      JSON.stringify({ v: 1, publications: [{ change: 'add-auth' }] }),
      'utf8',
    )
    rowsMock.mockResolvedValueOnce(rowsOf([{ name: 'add-auth', completedTasks: 2, totalTasks: 2 }]))
    const target = harness(new Map([['s1', cwd]]))
    const response = await target.route.fetch(archiveRequest({ session: 's1', name: 'add-auth' }))
    expect(response.status).toBe(409)
    expect(String((await bodyOf(response)).error)).toMatch(/malformed/u)
    expect(archiveMock).not.toHaveBeenCalled()
  })

  it('refuses a pending rollback journal without the engine gate', async () => {
    const cwd = workspace()
    const journalDir = join(cwd, '.dsh', 'workflows')
    mkdirSync(journalDir, { recursive: true })
    writeFileSync(
      join(journalDir, 'pending-publications.json'),
      JSON.stringify({
        v: 1,
        publications: [
          {
            change: 'add-auth',
            runId: 'run-1',
            paths: [{ path: 'openspec/changes/add-auth/reviews/0123456789abcdef.json' }],
          },
        ],
      }),
      'utf8',
    )
    rowsMock.mockResolvedValueOnce(rowsOf([{ name: 'add-auth', completedTasks: 2, totalTasks: 2 }]))
    const target = harness(new Map([['s1', cwd]]))
    const response = await target.route.fetch(archiveRequest({ session: 's1', name: 'add-auth' }))
    expect(response.status).toBe(409)
    expect(String((await bodyOf(response)).error)).toMatch(/rollback is pending/u)
    expect(archiveMock).not.toHaveBeenCalled()
  })

  it('lets the engine gate complete rollback recovery before archiving', async () => {
    const cwd = workspace()
    const journalDir = join(cwd, '.dsh', 'workflows')
    mkdirSync(journalDir, { recursive: true })
    const journal = join(journalDir, 'pending-publications.json')
    writeFileSync(
      journal,
      JSON.stringify({
        v: 1,
        publications: [
          {
            change: 'add-auth',
            runId: 'run-1',
            paths: [{ path: 'openspec/changes/add-auth/reviews/0123456789abcdef.json' }],
          },
        ],
      }),
      'utf8',
    )
    rowsMock
      .mockResolvedValueOnce(rowsOf([{ name: 'add-auth', completedTasks: 2, totalTasks: 2 }]))
      .mockResolvedValueOnce(
        rowsOf([], [{ name: '2026-11-11-add-auth', completedTasks: 2, totalTasks: 2 }]),
      )
    archiveMock.mockResolvedValue(undefined)
    const gate: Gate = {
      authorizeAndCheck: async () => {
        // The real gate settles pending rollbacks first; a completed recovery
        // clears the journal and then authorizes the click.
        rmSync(journal, { force: true })
        return { ok: true }
      },
    }
    const target = harness(new Map([['s1', cwd]]), gate)
    const response = await target.route.fetch(archiveRequest({ session: 's1', name: 'add-auth' }))
    expect(response.status).toBe(200)
    expect(target.gateCalls).toEqual([{ workspace: canonicalWorkspace(cwd), change: 'add-auth' }])
    expect(archiveMock).toHaveBeenCalledWith(canonicalWorkspace(cwd), 'add-auth')
  })

  it('proceeds with the task check only when the engine gate is absent', async () => {
    const cwd = workspace()
    rowsMock
      .mockResolvedValueOnce(rowsOf([{ name: 'add-auth', completedTasks: 2, totalTasks: 2 }]))
      .mockResolvedValueOnce(
        rowsOf([], [{ name: '2026-11-11-add-auth', completedTasks: 2, totalTasks: 2 }]),
      )
    archiveMock.mockResolvedValue(undefined)
    const target = harness(new Map([['s1', cwd]]))
    const response = await target.route.fetch(archiveRequest({ session: 's1', name: 'add-auth' }))
    expect(response.status).toBe(200)
    expect(await bodyOf(response)).toEqual({
      ok: true,
      name: '2026-11-11-add-auth',
      version: 1,
    })
    expect(archiveMock).toHaveBeenCalledTimes(1)
  })

  it('refuses a stale active row without running the gate or the archive', async () => {
    const cwd = workspace()
    rowsMock.mockResolvedValueOnce(rowsOf([]))
    const gate: Gate = { authorizeAndCheck: async () => ({ ok: true }) }
    const target = harness(new Map([['s1', cwd]]), gate)
    const response = await target.route.fetch(archiveRequest({ session: 's1', name: 'add-auth' }))
    expect(response.status).toBe(409)
    expect(String((await bodyOf(response)).error)).toMatch(/not an active change/u)
    expect(target.gateCalls).toEqual([])
    expect(archiveMock).not.toHaveBeenCalled()
  })

  it('rechecks completion at execution time even when the displayed row was complete', async () => {
    const cwd = workspace()
    activeRowsMock.mockResolvedValueOnce([
      {
        name: 'add-auth',
        completedTasks: 2,
        totalTasks: 2,
        status: 'complete',
        modified: null,
        archived: false,
      },
    ])
    rowsMock.mockResolvedValueOnce(rowsOf([{ name: 'add-auth', completedTasks: 1, totalTasks: 2 }]))
    const target = harness(new Map([['s1', cwd]]))
    const warm = await getRoute(target, CHANGES_ROUTE, '?session=s1&active=1')
    expect(warm.status).toBe(200)
    const warmBody = (await warm.json()) as { changes: Array<{ status: string }> }
    expect(warmBody.changes[0]?.status).toBe('complete')

    const response = await target.route.fetch(archiveRequest({ session: 's1', name: 'add-auth' }))
    expect(response.status).toBe(409)
    expect(String((await bodyOf(response)).error)).toMatch(/not complete/u)
    expect(archiveMock).not.toHaveBeenCalled()
  })

  it('invalidates Changes, Archive and Specs reads for every session after success', async () => {
    const cwd = workspace()
    const activeRow = {
      name: 'add-auth',
      completedTasks: 2,
      totalTasks: 2,
      status: 'complete',
      modified: null,
      archived: false,
    }
    activeRowsMock.mockResolvedValueOnce([activeRow]).mockResolvedValue([])
    rowsMock
      .mockResolvedValueOnce(rowsOf([{ name: 'add-auth', completedTasks: 2, totalTasks: 2 }]))
      .mockResolvedValueOnce(rowsOf([{ name: 'add-auth', completedTasks: 2, totalTasks: 2 }]))
      .mockResolvedValue(
        rowsOf([], [{ name: '2026-11-11-add-auth', completedTasks: 2, totalTasks: 2 }]),
      )
    archiveMock.mockResolvedValue(undefined)
    const target = harness(
      new Map([
        ['s1', cwd],
        ['s2', cwd],
      ]),
    )

    expect((await getRoute(target, CHANGES_ROUTE, '?session=s1&active=1')).status).toBe(200)
    expect((await getRoute(target, SPECS_ROUTE, '?session=s1')).status).toBe(200)
    expect(activeRowsMock).toHaveBeenCalledTimes(1)
    expect(capabilitiesMock).toHaveBeenCalledTimes(1)
    const gitCalls = execFileMock.mock.calls.length

    const archived = await target.route.fetch(archiveRequest({ session: 's1', name: 'add-auth' }))
    expect(archived.status).toBe(200)
    expect(await bodyOf(archived)).toEqual({
      ok: true,
      name: '2026-11-11-add-auth',
      version: 1,
    })

    // Changes re-reads the active family; the empty preview reuses the archived rows.
    const changes = await getRoute(target, CHANGES_ROUTE, '?session=s1&active=1')
    expect(changes.status).toBe(200)
    expect((await changes.json()) as { changes: unknown[] }).toMatchObject({ changes: [] })
    expect(activeRowsMock).toHaveBeenCalledTimes(2)

    // A second session of the same workspace shares the new version.
    const shared = await getRoute(target, CHANGES_ROUTE, '?session=s2&active=1')
    expect(shared.status).toBe(200)
    expect(activeRowsMock).toHaveBeenCalledTimes(2)

    // Specs re-reads its inventory; the archive cards re-read file facts and Git.
    expect((await getRoute(target, SPECS_ROUTE, '?session=s2')).status).toBe(200)
    expect(capabilitiesMock).toHaveBeenCalledTimes(2)
    expect((await getRoute(target, CHANGES_ROUTE, '?session=s2&archive=1')).status).toBe(200)
    expect(execFileMock.mock.calls.length).toBeGreaterThan(gitCalls)
  })

  it('decides from a read started after the POST instead of joining a pending counter read', async () => {
    const cwd = workspace()
    const held = deferred<unknown>()
    // The counters request reads the archive family and stays open while the
    // CLI result changes from 2/2 to 1/2 on disk.
    rowsMock
      .mockReturnValueOnce(held.promise)
      .mockResolvedValueOnce(rowsOf([{ name: 'add-auth', completedTasks: 1, totalTasks: 2 }]))
    archiveMock.mockResolvedValue(undefined)
    const target = harness(new Map([['s1', cwd]]))

    const pendingTotals = getRoute(target, CHANGES_ROUTE, '?session=s1&totals=1')
    expect(rowsMock).toHaveBeenCalledTimes(1)

    const response = await target.route.fetch(archiveRequest({ session: 's1', name: 'add-auth' }))
    expect(response.status).toBe(409)
    expect(String((await bodyOf(response)).error)).toMatch(/not complete \(1\/2/u)
    expect(archiveMock).not.toHaveBeenCalled()
    // The decision started its own membership-and-progress read.
    expect(rowsMock).toHaveBeenCalledTimes(2)

    held.resolve(rowsOf([{ name: 'add-auth', completedTasks: 2, totalTasks: 2 }]))
    expect((await pendingTotals).status).toBe(200)
  })

  it('re-reads the current version instead of returning an archived row to a second session', async () => {
    const cwd = workspace()
    const held = deferred<unknown>()
    const archivedRows = rowsOf(
      [],
      [{ name: '2026-11-11-add-auth', completedTasks: 2, totalTasks: 2 }],
    )
    activeRowsMock.mockReturnValueOnce(held.promise).mockResolvedValue([])
    rowsMock
      .mockResolvedValueOnce(rowsOf([{ name: 'add-auth', completedTasks: 2, totalTasks: 2 }]))
      .mockResolvedValue(archivedRows)
    archiveMock.mockResolvedValue(undefined)
    const target = harness(
      new Map([
        ['s1', cwd],
        ['s2', cwd],
      ]),
    )

    // A second session's Changes view is already reading when the first archives.
    const pending = getRoute(target, CHANGES_ROUTE, '?session=s2&active=1')
    const archived = await target.route.fetch(archiveRequest({ session: 's1', name: 'add-auth' }))
    expect(archived.status).toBe(200)
    held.resolve([
      {
        name: 'add-auth',
        completedTasks: 2,
        totalTasks: 2,
        status: 'complete',
        modified: null,
        archived: false,
      },
    ])
    const current = await pending
    expect(current.status).toBe(200)
    const body = (await current.json()) as {
      changes: unknown[]
      archived: unknown[]
      counts: { archived: number }
      version: number
    }
    // The obsolete completion re-read the archive's version: no removed row.
    expect(body.changes).toEqual([])
    expect(body.counts.archived).toBe(1)
    expect(body.version).toBe(1)
    expect(activeRowsMock).toHaveBeenCalledTimes(2)

    // The second session's Archive view reads the moved row from the same version.
    const archiveView = await getRoute(target, CHANGES_ROUTE, '?session=s2&archive=1')
    expect(archiveView.status).toBe(200)
    const archiveBody = (await archiveView.json()) as { archived: Array<{ name: string }> }
    expect(archiveBody.archived.map((row) => row.name)).toEqual(['2026-11-11-add-auth'])
  })

  it('refuses a click on a card from another workspace before the gate or the CLI', async () => {
    const cardWorkspace = workspace()
    const currentWorkspace = workspace()
    const workspaces = new Map([['s1', cardWorkspace]])
    const gate: Gate = { authorizeAndCheck: async () => ({ ok: true }) }
    const target = harness(workspaces, gate)
    // The card was painted from the first root; the session's root moved since.
    workspaces.set('s1', currentWorkspace)
    const response = await target.route.fetch(
      archiveRequest({
        session: 's1',
        name: 'add-auth',
        workspace: workspaceIdentity(canonicalWorkspace(cardWorkspace)),
      }),
    )
    expect(response.status).toBe(409)
    const body = await bodyOf(response)
    expect(body.code).toBe('workspace')
    expect(String(body.error)).toMatch(/workspace this session has left/u)
    expect(target.gateCalls).toEqual([])
    expect(rowsMock).not.toHaveBeenCalled()
    expect(archiveMock).not.toHaveBeenCalled()
  })

  it('refuses a session that is not live in this host', async () => {
    const target = harness(new Map())
    const response = await target.route.fetch(
      archiveRequest({ session: 'missing', name: 'add-auth' }),
    )
    expect(response.status).toBe(400)
    expect((await bodyOf(response)).error).toMatch(/not live/u)
    expect(rowsMock).not.toHaveBeenCalled()
    expect(listMock).not.toHaveBeenCalled()
    expect(archiveMock).not.toHaveBeenCalled()
  })
})
