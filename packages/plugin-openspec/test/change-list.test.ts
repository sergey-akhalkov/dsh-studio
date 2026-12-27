import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  commitFor,
  commitWebBase,
  GIT_MAX_OUTPUT_BYTES,
  GIT_TIMEOUT_MS,
  LIST_TIMEOUT_MS,
  MALFORMED_MESSAGE,
  MISSING_CLI_MESSAGE,
  NO_LOCAL_ROOT_MESSAGE,
  proposalWhy,
  readGitLog,
  archiveWorkspaceChange as runArchiveWorkspaceChange,
  listWorkspaceChanges as runListWorkspaceChanges,
  TIMEOUT_MESSAGE,
} from '../src/host/change-list.ts'
import { invalidateOpenSpecCli, withOpenSpecCli } from '../src/host/cli-context.ts'
import { CHANGES_ROUTE, registerChangeRoute, SPECS_ROUTE } from '../src/host/index.ts'
import { testContextStatus, testRuntime } from './helpers/runtime.ts'

const SELECTION = {
  executable: process.execPath,
  version: '2.4.2',
  source: 'managed' as const,
  generation: 1,
}

const listWorkspaceChanges = (...args: Parameters<typeof runListWorkspaceChanges>) =>
  withOpenSpecCli(SELECTION, () => runListWorkspaceChanges(...args))

const archiveWorkspaceChange = (workspace: string, name: string) =>
  withOpenSpecCli(SELECTION, () => runArchiveWorkspaceChange(workspace, name))

const { spawnMock, execFileMock, readdirMock, readFileMock, actualFs } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  execFileMock: vi.fn(),
  readdirMock: vi.fn(),
  readFileMock: vi.fn(),
  actualFs: { readdirSync: undefined as unknown, readFile: undefined as unknown },
}))
vi.mock('node:child_process', () => ({ spawn: spawnMock, execFile: execFileMock }))
// The archive tree is expensive; instrument the two calls that reach it so a
// test can assert exactly which archived cards a view read, and when.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  actualFs.readdirSync = actual.readdirSync
  return {
    ...actual,
    readdirSync: (...args: unknown[]) => (readdirMock as (...a: unknown[]) => unknown)(...args),
  }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  actualFs.readFile = actual.readFile
  return {
    ...actual,
    readFile: (...args: unknown[]) => (readFileMock as (...a: unknown[]) => unknown)(...args),
  }
})

class FakeStream extends EventEmitter {
  setEncoding(): void {}
}

class FakeChild extends EventEmitter {
  readonly pid = 4242
  readonly stdout = new FakeStream()
  readonly stderr = new FakeStream()
}

const temporary: string[] = []

/** The real PATH before each test replaces it with a fake `openspec` directory. */
const ORIGINAL_PATH = process.env.PATH

function temporaryDirectory(prefix: string): string {
  // The plugin canonicalizes the workspace, so expectations must name the same
  // spelling: a 8.3 or junction temp path would otherwise mismatch the report.
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)))
  temporary.push(directory)
  return directory
}

function workspace(withRoot: boolean): string {
  const directory = temporaryDirectory('openspec-workspace-')
  if (withRoot) mkdirSync(join(directory, 'openspec'))
  return directory
}

interface CliRow {
  readonly name: string
  readonly completedTasks: number
  readonly totalTasks: number
  readonly status: 'no-tasks' | 'complete' | 'in-progress'
  readonly archived?: boolean
  readonly lastModified?: string | null
}

function listOutput(root: string, rows: readonly CliRow[]): string {
  return JSON.stringify({
    changes: rows.map((entry) => ({
      name: entry.name,
      completedTasks: entry.completedTasks,
      totalTasks: entry.totalTasks,
      status: entry.status,
      lastModified: entry.lastModified ?? '2026-11-05T00:00:00.000Z',
      archived: entry.archived ?? false,
    })),
    root: { path: root, source: 'nearest' },
  })
}

function specsOutput(
  root: string,
  specs: readonly { id: string; requirementCount: number }[],
): string {
  return JSON.stringify({ specs, root: { path: root, source: 'nearest' } })
}

/** Collect one fresh child per `spawn` call, so concurrent calls stay separate. */
function spawnQueue(): FakeChild[] {
  const children: FakeChild[] = []
  spawnMock.mockImplementation(() => {
    const child = new FakeChild()
    children.push(child)
    return child
  })
  return children
}

function complete(
  child: FakeChild | undefined,
  code: number | null,
  stdout = '',
  stderr = '',
): void {
  if (child === undefined) throw new Error('the CLI was not spawned')
  if (stdout !== '') child.stdout.emit('data', stdout)
  if (stderr !== '') child.stderr.emit('data', stderr)
  child.emit('close', code)
}

/** Answer the two reads a change-list call spawns, in spawn order. */
function answerList(children: readonly FakeChild[], list: string, specs: string): void {
  complete(children[0], 0, list)
  complete(children[1], 0, specs)
}

/** The CLI arguments after the `openspec` token, on either platform branch. */
function commandOf(args: readonly string[]): string[] {
  if (args[0] === '/d') {
    const line = args[3] ?? ''
    const tokens = [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((match) => match[1] ?? match[2] ?? '')
    return tokens.slice(1)
  }
  return [...args]
}

/** Every spawned CLI command, in spawn order. */
function spawnedCommands(): string[][] {
  return spawnMock.mock.calls.map((call) => commandOf(call[1] as readonly string[]))
}

interface ChangeFixture {
  readonly proposal?: string
  readonly design?: string
  readonly tasks?: string
  readonly specs?: Readonly<Record<string, string>>
}

/** Write one active or archived change under the workspace's own OpenSpec root. */
function writeChange(
  directory: string,
  name: string,
  fixture: ChangeFixture,
  archived = false,
): string {
  const changeDirectory = join(
    directory,
    'openspec',
    'changes',
    ...(archived ? ['archive'] : []),
    name,
  )
  mkdirSync(changeDirectory, { recursive: true })
  for (const artifact of ['proposal', 'design', 'tasks'] as const) {
    const body = fixture[artifact]
    if (body !== undefined) writeFileSync(join(changeDirectory, `${artifact}.md`), body)
  }
  for (const [capability, body] of Object.entries(fixture.specs ?? {})) {
    mkdirSync(join(changeDirectory, 'specs', capability), { recursive: true })
    writeFileSync(join(changeDirectory, 'specs', capability, 'spec.md'), body)
  }
  return changeDirectory
}

function gitOutput(commits: readonly { short: string; paths: readonly string[] }[]): string {
  return commits
    .map(
      (commit) =>
        `\0${commit.short}\t2026-11-01T10:00:00+03:00\tcommit ${commit.short}\n${commit.paths.join('\n')}\n`,
    )
    .join('')
}

/** Force one platform branch for a test and restore it even when the test throws. */
async function withPlatform(platform: NodeJS.Platform, run: () => Promise<void>): Promise<void> {
  const original = process.platform
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  try {
    await run()
  } finally {
    Object.defineProperty(process, 'platform', { value: original, configurable: true })
  }
}

/** Every path the source read under an archive directory; both calls pass through. */
function archiveAccess(): string[] {
  const paths = [
    ...readdirMock.mock.calls.map((call) => String(call[0])),
    ...readFileMock.mock.calls.map((call) => String(call[0])),
  ]
  return paths.filter(
    (path) => path.includes(`${sep}archive${sep}`) || path.endsWith(`${sep}archive`),
  )
}

// The instrumented calls stay real; each test asserts over their recorded calls.
readdirMock.mockImplementation((...args: unknown[]) =>
  (actualFs.readdirSync as (...a: unknown[]) => unknown)(...args),
)
readFileMock.mockImplementation((...args: unknown[]) =>
  (actualFs.readFile as (...a: unknown[]) => unknown)(...args),
)

beforeEach(() => {
  vi.clearAllMocks()
  // Git is optional: every unconfigured read behaves like a non-repository.
  execFileMock.mockImplementation(
    (_file: string, _args: string[], _options: unknown, callback: (error: Error) => void) => {
      callback(new Error('not a git repository'))
    },
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('openspec change list', () => {
  it('lists active and archived rows with phase, presence, summary and commit facts', async () => {
    const cwd = workspace(true)
    writeChange(cwd, 'add-auth', {
      proposal: '# Proposal\n\n## Why\n\nAdds authentication for\noperators.\n\n## What\n\n- x\n',
      design: '# Design\n',
      tasks: '- [x] one\n- [ ] two\n- [ ] three\n',
      specs: {
        alpha: '# Delta\n\n### Requirement: One\n\nText.\n\n### Requirement: Two\n\nText.\n',
      },
    })
    writeChange(
      cwd,
      '2026-10-27-old-work',
      { proposal: '# Proposal\n\n## Why\n\nOld work.\n', specs: { alpha: '# Old\n' } },
      true,
    )
    const git = gitOutput([
      {
        short: 'abc1234',
        paths: ['openspec/changes/add-auth/tasks.md', 'openspec/specs/alpha/spec.md'],
      },
      {
        short: 'def5678',
        paths: ['openspec/changes/archive/2026-10-27-old-work/proposal.md'],
      },
    ])
    execFileMock.mockImplementation(
      (
        _file: string,
        _args: string[],
        _options: unknown,
        callback: (error: null, stdout: string) => void,
      ) => {
        callback(null, git)
      },
    )
    const children = spawnQueue()
    const pending = listWorkspaceChanges(cwd)
    answerList(
      children,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 1, totalTasks: 3, status: 'in-progress' },
        {
          name: '2026-10-27-old-work',
          completedTasks: 4,
          totalTasks: 4,
          status: 'complete',
          archived: true,
        },
      ]),
      specsOutput(cwd, [
        { id: 'alpha', requirementCount: 3 },
        { id: 'beta', requirementCount: 1 },
      ]),
    )
    const list = await pending
    expect(list.counts).toEqual({ active: 1, archived: 1, capabilities: 2 })
    expect(list.changes).toEqual([
      {
        name: 'add-auth',
        completedTasks: 1,
        totalTasks: 3,
        status: 'in-progress',
        modified: '2026-11-05T00:00:00.000Z',
        archived: false,
        phase: 'applying',
        archivedAt: null,
        summary: 'Adds authentication for operators.',
        why: 'Adds authentication for operators.',
        requirementCount: 2,
        deltaCapabilities: ['alpha'],
        commit: {
          short: 'abc1234',
          at: '2026-11-01T10:00:00+03:00',
          subject: 'commit abc1234',
        },
        presence: { proposal: true, design: true, tasks: true, specs: 1 },
      },
    ])
    expect(list.archived[0]).toMatchObject({
      name: '2026-10-27-old-work',
      phase: 'archived',
      archived: true,
      archivedAt: '2026-10-27',
      summary: 'Old work.',
      why: 'Old work.',
      requirementCount: 0,
      presence: { proposal: true, design: false, tasks: false, specs: 1 },
      commit: { short: 'def5678' },
    })
    expect(spawnMock.mock.calls[0]?.[2]).toMatchObject({ cwd })
    expect(spawnMock.mock.calls.map((call) => call[1])).toEqual([
      ['list', '--all', '--json'],
      ['list', '--specs', '--json'],
    ])
    expect(spawnMock.mock.calls.map((call) => call[0])).toEqual([
      process.execPath,
      process.execPath,
    ])
  })

  it('reports each row delta capability ids, including a nested id and none', async () => {
    const cwd = workspace(true)
    writeChange(cwd, 'multi', {
      specs: {
        'identity/auth': '# Nested\n',
        billing: '# Billing\n',
      },
    })
    writeChange(cwd, 'none', {})
    writeChange(cwd, '2026-10-27-old-work', { specs: { legacy: '# Old\n' } }, true)
    const children = spawnQueue()
    const pending = listWorkspaceChanges(cwd)
    answerList(
      children,
      listOutput(cwd, [
        { name: 'multi', completedTasks: 0, totalTasks: 0, status: 'no-tasks' },
        { name: 'none', completedTasks: 0, totalTasks: 0, status: 'no-tasks' },
        {
          name: '2026-10-27-old-work',
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete',
          archived: true,
        },
      ]),
      specsOutput(cwd, []),
    )
    const list = await pending
    expect(list.changes.map((row) => row.deltaCapabilities)).toEqual([
      ['billing', 'identity/auth'],
      [],
    ])
    expect(list.archived[0]?.deltaCapabilities).toEqual(['legacy'])
    // The rest of the row keeps its documented shape.
    expect(list.changes[0]).toMatchObject({
      name: 'multi',
      phase: 'planning',
      requirementCount: 0,
      presence: { proposal: false, design: false, tasks: false, specs: 2 },
    })
  })

  it('keeps the whole Why section for the card tooltip', () => {
    expect(
      proposalWhy(
        '# Proposal\n\n## Why\n\nFirst paragraph.\n\nSecond paragraph.\n\n## What\n\n- x\n',
      ),
    ).toBe('First paragraph. Second paragraph.')
    expect(proposalWhy('# Proposal\n\nNo Why heading here.')).toBeNull()
    expect(proposalWhy('# Proposal\n\n## Why\n\n' + 'x'.repeat(3000))).toHaveLength(2000)
  })

  it('derives each phase from the counts and the archive flag', async () => {
    const cwd = workspace(true)
    writeChange(cwd, 'planning', { proposal: '# Why\n\nNot written.\n' })
    writeChange(cwd, 'ready', { tasks: '- [ ] one\n' })
    writeChange(cwd, 'applying', { tasks: '- [x] one\n- [ ] two\n' })
    writeChange(cwd, 'done', { tasks: '- [x] one\n' })
    writeChange(cwd, '2026-01-02-old', { tasks: '- [x] one\n' }, true)
    const children = spawnQueue()
    const pending = listWorkspaceChanges(cwd)
    answerList(
      children,
      listOutput(cwd, [
        { name: 'planning', completedTasks: 0, totalTasks: 0, status: 'no-tasks' },
        { name: 'ready', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
        { name: 'applying', completedTasks: 1, totalTasks: 2, status: 'in-progress' },
        { name: 'done', completedTasks: 1, totalTasks: 1, status: 'complete' },
        {
          name: '2026-01-02-old',
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete',
          archived: true,
        },
      ]),
      specsOutput(cwd, []),
    )
    const list = await pending
    expect(list.changes.map((row) => row.phase)).toEqual([
      'planning',
      'ready-to-apply',
      'applying',
      'complete',
    ])
    expect(list.archived[0]?.phase).toBe('archived')
    expect(list.counts).toEqual({ active: 4, archived: 1, capabilities: 0 })
  })

  it('keeps the active changes array free of archived rows', async () => {
    const cwd = workspace(true)
    const children = spawnQueue()
    const pending = listWorkspaceChanges(cwd)
    answerList(
      children,
      listOutput(cwd, [
        { name: 'open-work', completedTasks: 0, totalTasks: 0, status: 'no-tasks' },
        {
          name: '2026-01-02-closed',
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete',
          archived: true,
        },
      ]),
      specsOutput(cwd, []),
    )
    const list = await pending
    expect(list.changes.map((row) => row.name)).toEqual(['open-work'])
    expect(list.changes.every((row) => !row.archived)).toBe(true)
    expect(list.archived.map((row) => row.name)).toEqual(['2026-01-02-closed'])
  })

  it('reports a missing proposal summary as null', async () => {
    const cwd = workspace(true)
    writeChange(cwd, 'no-proposal', { tasks: '- [ ] one\n' })
    writeChange(cwd, 'no-why', { proposal: '# Proposal\n\nOnly prose here.\n' })
    const children = spawnQueue()
    const pending = listWorkspaceChanges(cwd)
    answerList(
      children,
      listOutput(cwd, [
        { name: 'no-proposal', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
        { name: 'no-why', completedTasks: 0, totalTasks: 0, status: 'no-tasks' },
      ]),
      specsOutput(cwd, []),
    )
    const list = await pending
    expect(list.changes.map((row) => row.summary)).toEqual([null, 'Only prose here.'])
  })

  it('refuses a workspace without its own root before running the CLI', async () => {
    await expect(listWorkspaceChanges(workspace(false))).rejects.toThrow(NO_LOCAL_ROOT_MESSAGE)
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('refuses an ancestor root reported by the CLI', async () => {
    const cwd = workspace(true)
    const ancestor = temporaryDirectory('openspec-ancestor-')
    const children = spawnQueue()
    const rejection = expect(listWorkspaceChanges(cwd)).rejects.toThrow(NO_LOCAL_ROOT_MESSAGE)
    answerList(children, listOutput(ancestor, []), specsOutput(ancestor, []))
    await rejection
  })

  it('refuses a null root', async () => {
    const cwd = workspace(true)
    const children = spawnQueue()
    const rejection = expect(listWorkspaceChanges(cwd)).rejects.toThrow(NO_LOCAL_ROOT_MESSAGE)
    complete(children[0], 0, JSON.stringify({ changes: [], root: null }))
    complete(children[1], 0, JSON.stringify({ specs: [], root: null }))
    await rejection
  })

  it('refuses a missing selected runtime before spawning', async () => {
    await expect(runListWorkspaceChanges(workspace(true))).rejects.toThrow(MISSING_CLI_MESSAGE)
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('maps a non-zero exit to its stderr', async () => {
    const cwd = workspace(true)
    const children = spawnQueue()
    const rejection = expect(listWorkspaceChanges(cwd)).rejects.toThrow(
      '`openspec list --all` failed: not a valid workspace',
    )
    complete(children[0], 1, '', 'not a valid workspace')
    complete(children[1], 1, '', 'not a valid workspace')
    await rejection
  })

  it('maps a non-zero exit that carries a null root to the no-root error', async () => {
    const cwd = workspace(true)
    const children = spawnQueue()
    const rejection = expect(listWorkspaceChanges(cwd)).rejects.toThrow(NO_LOCAL_ROOT_MESSAGE)
    complete(children[0], 1, JSON.stringify({ changes: [], root: null }))
    complete(children[1], 1, JSON.stringify({ specs: [], root: null }))
    await rejection
  })

  it('maps malformed JSON and malformed changes to the readable error', async () => {
    const cwd = workspace(true)
    const first = spawnQueue()
    const rejection = expect(listWorkspaceChanges(cwd)).rejects.toThrow(MALFORMED_MESSAGE)
    complete(first[0], 0, 'not json')
    complete(first[1], 0, specsOutput(cwd, []))
    await rejection

    const second = spawnQueue()
    const secondRejection = expect(listWorkspaceChanges(cwd)).rejects.toThrow(MALFORMED_MESSAGE)
    complete(
      second[0],
      0,
      listOutput(cwd, [{ name: 'x', completedTasks: 1, totalTasks: 2, status: 'in-progress' }]),
    )
    complete(second[1], 0, 'not json')
    await secondRejection
  })

  it('times out and awaits the whole process tree kill', async () => {
    vi.useFakeTimers()
    execFileMock.mockImplementation(
      (_file: string, _args: string[], _options: unknown, callback: (error: null) => void) => {
        callback(null)
      },
    )
    const cwd = workspace(true)
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
    const children = spawnQueue()
    const rejection = expect(listWorkspaceChanges(cwd)).rejects.toThrow(TIMEOUT_MESSAGE)
    await vi.advanceTimersByTimeAsync(LIST_TIMEOUT_MS)
    await rejection
    expect(children).toHaveLength(2)
    if (process.platform === 'win32') {
      expect(execFileMock).toHaveBeenCalledWith(
        'taskkill',
        expect.arrayContaining(['/T', '/F']),
        { windowsHide: true },
        expect.any(Function),
      )
    } else {
      expect(kill).toHaveBeenCalledWith(-4242, 'SIGKILL')
    }
    kill.mockRestore()
  })

  it('detaches the POSIX call and kills its process group', async () => {
    vi.useFakeTimers()
    await withPlatform('linux', async () => {
      const cwd = workspace(true)
      const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
      spawnQueue()
      const rejection = expect(listWorkspaceChanges(cwd)).rejects.toThrow(TIMEOUT_MESSAGE)
      await vi.advanceTimersByTimeAsync(LIST_TIMEOUT_MS)
      await rejection
      expect(spawnMock.mock.calls.at(-1)?.[2]).toMatchObject({ detached: true })
      expect(kill).toHaveBeenCalledWith(-4242, 'SIGKILL')
      kill.mockRestore()
    })
  })
})

describe('git provenance', () => {
  it('maps a repository remote to a commit page without its credentials', () => {
    expect(commitWebBase('https://github.com/o/r.git')).toBe('https://github.com/o/r')
    expect(commitWebBase('https://user:token@github.com/o/r.git')).toBe('https://github.com/o/r')
    expect(commitWebBase('git@github.com:o/r.git')).toBe('https://github.com/o/r')
    expect(commitWebBase('ssh://git@git.example.com:2222/o/r.git')).toBe(
      'https://git.example.com/o/r',
    )
    expect(commitWebBase('git.example.com:o/r')).toBe('https://git.example.com/o/r')
    expect(commitWebBase('https://gitlab.com/group/sub/r')).toBe('https://gitlab.com/group/sub/r')
    expect(commitWebBase('git.example.com\\repo')).toBeNull()
    expect(commitWebBase('/srv/git/r.git')).toBeNull()
    expect(commitWebBase('not a remote')).toBeNull()
  })

  it('adds the origin commit page to every read commit', async () => {
    const cwd = workspace(true)
    const runner = vi.fn(async (args: readonly string[]) =>
      args[0] === 'remote'
        ? 'git@github.com:o/r.git\n'
        : '\0abc1234\t2026-11-01T10:00:00+03:00\tfeat\nopenspec/changes/a/tasks.md\n',
    )
    const entries = await readGitLog(cwd, ['openspec/changes'], runner)
    expect(entries?.[0]?.commit.url).toBe('https://github.com/o/r/commit/abc1234')
    expect(runner).toHaveBeenLastCalledWith(['remote', 'get-url', 'origin'], cwd)
  })

  it('keeps commits when the origin remote cannot be read', async () => {
    const cwd = workspace(true)
    const entries = await readGitLog(cwd, ['openspec/changes'], async (args) => {
      if (args[0] === 'remote') throw new Error('no origin remote')
      return '\0abc1234\t2026-11-01T10:00:00+03:00\tfeat\nopenspec/changes/a/tasks.md\n'
    })
    expect(entries?.[0]?.commit).not.toHaveProperty('url')
  })

  it('reads one batched log and maps a file or directory path to its newest commit', async () => {
    const cwd = workspace(true)
    const runner = vi.fn(async () =>
      [
        '\x00abc1234\t2026-11-01T10:00:00+03:00\tfeat: newer',
        'openspec/changes/add-auth/tasks.md',
        '',
        '\x00def5678\t2026-10-01T09:00:00+03:00\tdocs: older',
        'openspec/specs/alpha/spec.md',
        '',
      ].join('\n'),
    )
    const entries = await readGitLog(cwd, ['openspec/changes', 'openspec/specs'], runner)
    expect(runner).toHaveBeenCalledWith(
      [
        'log',
        '-n',
        '300',
        '--name-only',
        '--relative',
        '--pretty=format:%x00%h%x09%aI%x09%s',
        '--',
        'openspec/changes',
        'openspec/specs',
      ],
      cwd,
    )
    expect(commitFor(entries, 'openspec/changes/add-auth')).toMatchObject({ short: 'abc1234' })
    expect(commitFor(entries, 'openspec/specs/alpha')).toMatchObject({ short: 'def5678' })
    expect(commitFor(entries, 'openspec/changes/other')).toBeNull()
  })

  it('resolves null for no repository, ENOENT and a timeout', async () => {
    const cwd = workspace(true)
    await expect(
      readGitLog(cwd, ['openspec'], async () => {
        throw Object.assign(new Error('not a repository'), { code: 128 })
      }),
    ).resolves.toBeNull()
    await expect(
      readGitLog(cwd, ['openspec'], async () => {
        throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' })
      }),
    ).resolves.toBeNull()
    await expect(
      readGitLog(cwd, ['openspec'], async () => {
        throw new Error('timed out')
      }),
    ).resolves.toBeNull()
    await expect(readGitLog(cwd, ['openspec'], async () => 'not a log')).resolves.toBeNull()
  })

  it('refuses a path outside the workspace without running git', async () => {
    const cwd = workspace(true)
    const runner = vi.fn(async () => '')
    await expect(readGitLog(cwd, ['../outside'], runner)).resolves.toBeNull()
    await expect(readGitLog(cwd, [join(cwd, '..', 'outside')], runner)).resolves.toBeNull()
    expect(runner).not.toHaveBeenCalled()
  })

  it('rejects malformed headers and path lines instead of inventing provenance', async () => {
    const cwd = workspace(true)
    const badDate = await readGitLog(
      cwd,
      ['openspec'],
      async () => '\0abc1234\tnot-a-date\tsubject\nopenspec/changes/x/tasks.md\n',
    )
    expect(badDate).toBeNull()
    const badPath = await readGitLog(
      cwd,
      ['openspec'],
      async () =>
        '\0abc1234\t2026-11-01T10:00:00+03:00\tsubject\nopenspec/changes/x\tinjected.md\n',
    )
    expect(badPath).toBeNull()
    const badSection = await readGitLog(cwd, ['openspec'], async () =>
      [
        '\0abc1234\t2026-11-01T10:00:00+03:00\tfirst',
        'openspec/changes/a/f.md',
        '',
        '\0malformed header with spaces',
        'openspec/changes/x/tasks.md',
        '',
      ].join('\n'),
    )
    expect(badSection).toBeNull()
    const yearOnly = await readGitLog(
      cwd,
      ['openspec'],
      async () => '\0abc1234\t2026\tfirst\nopenspec/changes/a/f.md\n',
    )
    expect(yearOnly).toBeNull()
  })

  it('keeps an empty-subject commit separate from the previous one', async () => {
    const cwd = workspace(true)
    const entries = await readGitLog(cwd, ['openspec/changes'], async () =>
      [
        '\0abc1234\t2026-11-01T10:00:00+03:00\tfirst',
        'openspec/changes/a/f.md',
        '\0def5678\t2026-10-01T09:00:00+03:00\t',
        'openspec/changes/b/f.md',
        '',
      ].join('\n'),
    )
    expect(commitFor(entries, 'openspec/changes/a')).toMatchObject({ short: 'abc1234' })
    expect(commitFor(entries, 'openspec/changes/b')).toMatchObject({ short: 'def5678' })
  })

  it('frames a merge commit with no file rows before the next header', async () => {
    const cwd = workspace(true)
    const entries = await readGitLog(cwd, ['openspec/changes'], async () =>
      [
        '\0e3ff66e\t2026-11-02T10:00:00+03:00\tMerge branch main',
        '\x0052b5aff\t2026-11-01T10:00:00+03:00\tsecond',
        'openspec/changes/a/f.md',
        '',
      ].join('\n'),
    )
    expect(entries?.map((entry) => entry.commit.short)).toEqual(['e3ff66e', '52b5aff'])
    expect(commitFor(entries, 'openspec/changes/a')).toMatchObject({ short: '52b5aff' })
  })

  it('maps commits from a workspace nested inside a repository', async () => {
    vi.stubEnv('PATH', ORIGINAL_PATH ?? '')
    const repo = temporaryDirectory('openspec-git-')
    const real = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    real.execFileSync('git', ['init', '-q'], { cwd: repo })
    const nested = join(repo, 'packages', 'pkg')
    mkdirSync(join(nested, 'openspec', 'specs', 'alpha'), { recursive: true })
    writeFileSync(join(nested, 'openspec', 'specs', 'alpha', 'spec.md'), '# A\n')
    real.execFileSync('git', ['add', '-A'], { cwd: repo })
    real.execFileSync(
      'git',
      ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'commit', '-qm', 'add'],
      { cwd: repo },
    )
    const runner = async (args: readonly string[], cwd: string): Promise<string> =>
      real.execFileSync('git', [...args], {
        cwd,
        encoding: 'utf8',
        // The origin remote is absent here; keep git's complaint out of the test log.
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    const entries = await readGitLog(nested, ['openspec/specs/alpha'], runner)
    expect(commitFor(entries, 'openspec/specs/alpha')).not.toBeNull()
  })

  it('runs the real executor with fixed arguments and bounded options', async () => {
    const cwd = workspace(true)
    execFileMock.mockImplementation(
      (
        _file: string,
        _args: string[],
        _options: unknown,
        callback: (error: null, stdout: string) => void,
      ) => {
        callback(
          null,
          '\0abc1234\t2026-11-01T10:00:00+03:00\tfeat: work\nopenspec/changes/x/f.md\n',
        )
      },
    )
    const entries = await readGitLog(cwd, ['openspec/changes'])
    expect(entries).toHaveLength(1)
    expect(execFileMock).toHaveBeenCalledWith(
      'git',
      expect.arrayContaining(['log', '-n', '300', '--name-only', '--relative']),
      {
        cwd,
        windowsHide: true,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_OUTPUT_BYTES,
        encoding: 'utf8',
      },
      expect.any(Function),
    )
  })
})

interface FetchRoute {
  readonly path: string
  readonly methods: readonly string[]
  readonly requestBody: string
  fetch(request: Request): Promise<Response>
}

interface RouteHarness {
  readonly route: FetchRoute
  /** One request to any registered route, for a view this file does not own. */
  request(path: string, query: string): Promise<Response>
}

/** A desktop shell host has `connection.fetch` but no `webServer` service. */
function routeHarness(
  workspaces: ReadonlyMap<string, string>,
  reviewStatus?: {
    summaries(workspace: string, changes: readonly string[]): Promise<Record<string, unknown>>
  },
): RouteHarness {
  const routes = new Map<string, FetchRoute>()
  const services: Record<string, unknown> = {
    connection: {
      fetch: {
        register(value: FetchRoute) {
          routes.set(value.path, value)
          return () => {}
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
    webServer: {
      register() {
        throw new Error('the change list route must not depend on webServer')
      },
    },
    ...(reviewStatus === undefined ? {} : { workflowsReviewStatus: reviewStatus }),
  }
  const ctx = {
    get(name: string) {
      return services[name]
    },
  }
  registerChangeRoute(ctx as never, testRuntime(), testContextStatus)
  const routeOf = (path: string): FetchRoute => {
    const registered = routes.get(path)
    if (registered === undefined) throw new Error(`route ${path} not registered`)
    return registered
  }
  return {
    route: routeOf(CHANGES_ROUTE),
    request(path, query) {
      return routeOf(path).fetch(new Request(`http://localhost${path}${query}`, { method: 'GET' }))
    },
  }
}

describe('change list route', () => {
  it('registers an /api fetch route on the desktop shell carrier', () => {
    const harness = routeHarness(new Map())
    expect(harness.route).toMatchObject({
      path: CHANGES_ROUTE,
      methods: ['GET'],
      requestBody: 'buffered',
    })
  })

  it('returns the active rows plus the additive archived list and counts', async () => {
    const cwd = workspace(true)
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive work.\n' })
    writeChange(cwd, '2026-10-27-old', { proposal: '# Why\n\nOld work.\n' }, true)
    const harness = routeHarness(new Map([['s1', cwd]]))
    const children = spawnQueue()
    const pending = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1`, { method: 'GET' }),
    )
    expect(spawnMock.mock.calls[0]?.[0]).toBe(process.execPath)
    expect(spawnMock.mock.calls[0]?.[1]).toEqual(['list', '--all', '--json'])
    answerList(
      children,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 0, totalTasks: 0, status: 'no-tasks' },
        {
          name: '2026-10-27-old',
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete',
          archived: true,
        },
      ]),
      specsOutput(cwd, [{ id: 'alpha', requirementCount: 2 }]),
    )
    const response = await pending
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      changes: { name: string }[]
      archived: { name: string }[]
      counts: { active: number; archived: number; capabilities: number }
    }
    expect(body.changes.map((row) => row.name)).toEqual(['add-auth'])
    expect(body.archived.map((row) => row.name)).toEqual(['2026-10-27-old'])
    expect(body.counts).toEqual({ active: 1, archived: 1, capabilities: 1 })
  })

  it('adds runtime, context, and workflow metadata without changing successful fields', async () => {
    const cwd = workspace(true)
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive work.\n' })
    const harness = routeHarness(new Map([['s1', cwd]]))
    const children = spawnQueue()
    const pending = harness.request(CHANGES_ROUTE, '?session=s1')
    answerList(
      children,
      listOutput(cwd, [{ name: 'add-auth', completedTasks: 0, totalTasks: 0, status: 'no-tasks' }]),
      specsOutput(cwd, []),
    )
    const response = await pending
    expect(response.status).toBe(200)
    const body = (await response.json()) as Record<string, unknown>
    expect(body).toMatchObject({
      changes: [{ name: 'add-auth' }],
      counts: { active: 1, archived: 0, capabilities: 0 },
      runtime: {
        phase: 'ready',
        selection: { executable: process.execPath, version: '2.4.2', generation: 1 },
      },
      context: { state: 'not-checked' },
      workflows: {
        complete: false,
        workflows: {
          explore: { state: 'unknown', skill: 'openspec-explore' },
          propose: { state: 'unknown', skill: 'openspec-propose' },
          applyChange: { state: 'unknown', skill: 'openspec-apply-change' },
        },
      },
    })
  })

  it('attaches the engine review facts to active and archived rows', async () => {
    const cwd = workspace(true)
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive work.\n' })
    writeChange(cwd, '2026-10-27-old', { proposal: '# Why\n\nOld work.\n' }, true)
    const calls: { workspace: string; changes: readonly string[] }[] = []
    const review = {
      spec: {
        verdict: 'PASS',
        current: true,
        at: '2026-11-18T20:55:00.000Z',
        findings: 0,
        reviewer: 'codex',
      },
      tasks: { checked: 16, passed: 14, missing: ['2.3', '4.1'] },
    }
    const harness = routeHarness(new Map([['s1', cwd]]), {
      async summaries(workspace, changes) {
        calls.push({ workspace, changes })
        return { 'add-auth': review, '2026-10-27-old': review }
      },
    })
    const children = spawnQueue()
    const pending = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1`, { method: 'GET' }),
    )
    answerList(
      children,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 0, totalTasks: 0, status: 'no-tasks' },
        {
          name: '2026-10-27-old',
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete',
          archived: true,
        },
      ]),
      specsOutput(cwd, []),
    )
    const response = await pending
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      changes: { name: string; review?: unknown }[]
      archived: { name: string; review?: unknown }[]
      reviewAvailable?: boolean
    }
    expect(body.changes[0]?.review).toEqual(review)
    expect(body.archived[0]?.review).toEqual(review)
    expect(body.reviewAvailable).toBe(true)
    expect(calls).toEqual([{ workspace: cwd, changes: ['add-auth', '2026-10-27-old'] }])
  })

  it('omits the review field on a host without the workflows engine', async () => {
    const cwd = workspace(true)
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive work.\n' })
    const harness = routeHarness(new Map([['s1', cwd]]))
    const children = spawnQueue()
    const pending = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1`, { method: 'GET' }),
    )
    answerList(
      children,
      listOutput(cwd, [{ name: 'add-auth', completedTasks: 0, totalTasks: 0, status: 'no-tasks' }]),
      specsOutput(cwd, []),
    )
    const body = (await (await pending).json()) as {
      changes: { review?: unknown }[]
      reviewAvailable?: boolean
    }
    expect(body.changes[0]).not.toHaveProperty('review')
    expect(body).not.toHaveProperty('reviewAvailable')
  })

  it('attaches review facts to the Archive segment read', async () => {
    const cwd = workspace(true)
    const archivedName = '2026-10-27-old'
    writeChange(cwd, archivedName, { proposal: '# Why\n\nOld work.\n' }, true)
    const review = {
      spec: {
        verdict: 'PASS',
        current: true,
        at: '2026-11-18T20:55:00.000Z',
        findings: 0,
        reviewer: 'codex',
      },
      tasks: { checked: 1, passed: 1, missing: [] },
    }
    const calls: string[][] = []
    const harness = routeHarness(new Map([['s1', cwd]]), {
      async summaries(_workspace, changes) {
        calls.push([...changes])
        return { [archivedName]: review }
      },
    })
    const children = spawnQueue()
    const pending = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1&archive=1`, { method: 'GET' }),
    )
    answerList(
      children,
      listOutput(cwd, [
        {
          name: archivedName,
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete',
          archived: true,
        },
      ]),
      specsOutput(cwd, []),
    )
    const body = (await (await pending).json()) as {
      archived: Array<{ name: string; review?: unknown }>
      reviewAvailable?: boolean
    }
    expect(body.archived[0]?.review).toEqual(review)
    expect(body.reviewAvailable).toBe(true)
    expect(calls).toEqual([[archivedName]])
  })

  it('keeps the list when the review summary fails', async () => {
    const cwd = workspace(true)
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive work.\n' })
    const harness = routeHarness(new Map([['s1', cwd]]), {
      async summaries() {
        throw new Error('the review read failed')
      },
    })
    const children = spawnQueue()
    const pending = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1`, { method: 'GET' }),
    )
    answerList(
      children,
      listOutput(cwd, [{ name: 'add-auth', completedTasks: 0, totalTasks: 0, status: 'no-tasks' }]),
      specsOutput(cwd, []),
    )
    const response = await pending
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      changes: { name: string; review?: unknown }[]
      reviewAvailable?: boolean
    }
    expect(body.changes.map((row) => row.name)).toEqual(['add-auth'])
    expect(body.changes[0]).not.toHaveProperty('review')
    // The live route is still available even though the static summaries failed.
    expect(body.reviewAvailable).toBe(true)
  })

  it('scopes each session to its own workspace', async () => {
    const first = workspace(true)
    const second = workspace(true)
    const harness = routeHarness(
      new Map([
        ['s1', first],
        ['s2', second],
      ]),
    )
    const one = spawnQueue()
    const firstPending = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1`, { method: 'GET' }),
    )
    answerList(one, listOutput(first, []), specsOutput(first, []))
    expect((await firstPending).status).toBe(200)

    const two = spawnQueue()
    const secondPending = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s2`, { method: 'GET' }),
    )
    answerList(two, listOutput(second, []), specsOutput(second, []))
    expect((await secondPending).status).toBe(200)
    expect(spawnMock.mock.calls.map((call) => call[2])).toMatchObject([
      { cwd: first },
      { cwd: first },
      { cwd: second },
      { cwd: second },
    ])
  })

  it('rejects an unknown session without running the CLI', async () => {
    const harness = routeHarness(new Map())
    const pending = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=missing`, { method: 'GET' }),
    )
    const response = await pending
    expect(response.status).toBe(400)
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('requires a session id', async () => {
    const harness = routeHarness(new Map())
    const response = await harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}`, { method: 'GET' }),
    )
    expect(response.status).toBe(400)
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('reports the no-root error when the workspace has no local root', async () => {
    const child = workspace(false)
    const harness = routeHarness(new Map([['s1', child]]))
    const response = await harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1`, { method: 'GET' }),
    )
    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toMatchObject({
      error: NO_LOCAL_ROOT_MESSAGE,
      code: 'root',
    })
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('ignores request text other than the session id', async () => {
    const cwd = workspace(true)
    const harness = routeHarness(new Map([['s1', cwd]]))
    const children = spawnQueue()
    const pending = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1&path=/etc`),
    )
    answerList(children, listOutput(cwd, []), specsOutput(cwd, []))
    const response = await pending
    expect(response.status).toBe(200)
    expect(spawnMock.mock.calls[0]?.[2]).toMatchObject({ cwd })
  })

  it('serves cold Changes from one active list and active-row facts only', async () => {
    const cwd = workspace(true)
    writeChange(cwd, 'add-auth', {
      proposal: '# Proposal\n\n## Why\n\nAdds authentication.\n',
      specs: { alpha: '# Delta\n' },
    })
    writeChange(cwd, '2026-10-01-old', { proposal: '# Why\n\nOld.\n' }, true)
    const harness = routeHarness(new Map([['s1', cwd]]))
    const children = spawnQueue()
    const pending = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1&active=1`, { method: 'GET' }),
    )
    expect(children).toHaveLength(1)
    complete(
      children[0],
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 0, totalTasks: 2, status: 'in-progress' },
      ]),
    )
    const response = await pending
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      changes: Array<{
        name: string
        presence: unknown
        summary: string
        commit: unknown
        phase: string
      }>
      archived: unknown[]
      counts: unknown
      pending: string[]
    }
    expect(body.changes).toHaveLength(1)
    expect(body.changes[0]).toMatchObject({
      name: 'add-auth',
      phase: 'ready-to-apply',
      summary: 'Adds authentication.',
      commit: null,
      presence: { proposal: true, design: false, tasks: false, specs: 1 },
    })
    expect(body.archived).toEqual([])
    expect(body.counts).toMatchObject({ active: 1 })
    expect(body.pending).toEqual(['archive', 'specs'])
    expect(spawnedCommands()).toEqual([['list', '--json']])
    expect(execFileMock).not.toHaveBeenCalled()
    // The active paint never walks the archive directory.
    expect(archiveAccess()).toEqual([])
  })

  it('starts active-row review summaries alongside row file enrichment', async () => {
    const cwd = workspace(true)
    writeChange(cwd, 'add-auth', { proposal: '# Proposal\n\n## Why\n\nActive.\n' })
    const review = {
      spec: {
        verdict: 'PASS',
        current: true,
        at: '2026-12-14T00:00:00.000Z',
        findings: 0,
        reviewer: 'codex',
      },
      tasks: { checked: 0, passed: 0, missing: [] },
    }
    const summaryCalls: string[][] = []
    let holdSummaries = true
    let releaseSummaries: (() => void) | undefined
    const harness = routeHarness(new Map([['s1', cwd]]), {
      summaries(_workspace, changes) {
        summaryCalls.push([...changes])
        if (!holdSummaries) return Promise.resolve({ 'add-auth': review })
        return new Promise((resolve) => {
          releaseSummaries = () => resolve({ 'add-auth': review })
        })
      },
    })
    let markProposalRead!: () => void
    const proposalReadStarted = new Promise<void>((resolve) => {
      markProposalRead = resolve
    })
    let releaseProposal: (() => void) | undefined
    const actualReadFile = actualFs.readFile as (...args: unknown[]) => Promise<unknown>
    readFileMock.mockImplementation((...args: unknown[]) => {
      if (String(args[0]) === join(cwd, 'openspec', 'changes', 'add-auth', 'proposal.md')) {
        markProposalRead()
        return new Promise((resolve) => {
          releaseProposal = () => resolve(actualReadFile(...args))
        })
      }
      return actualReadFile(...args)
    })
    try {
      const children = spawnQueue()
      const pending = harness.route.fetch(
        new Request(`http://localhost${CHANGES_ROUTE}?session=s1&active=1`, { method: 'GET' }),
      )
      complete(
        children[0],
        0,
        listOutput(cwd, [
          { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
        ]),
      )
      await proposalReadStarted
      // The summaries start as soon as the CLI rows settle, before the row's
      // proposal read returns.
      expect(summaryCalls).toEqual([['add-auth']])
      releaseSummaries?.()
      releaseProposal?.()
      const response = await pending
      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        changes: Array<{ review?: unknown }>
        reviewAvailable?: boolean
      }
      expect(body.changes[0]?.review).toEqual(review)
      expect(body.reviewAvailable).toBe(true)
    } finally {
      holdSummaries = false
      releaseSummaries?.()
      releaseProposal?.()
      readFileMock.mockImplementation((...args: unknown[]) => actualReadFile(...args))
    }
  })

  it('starts a saved row’s review summary alongside its file enrichment', async () => {
    const cwd = workspace(true)
    writeChange(cwd, 'add-auth', { proposal: '# Proposal\n\n## Why\n\nActive.\n' })
    const review = {
      spec: {
        verdict: 'PASS',
        current: true,
        at: '2026-12-14T00:00:00.000Z',
        findings: 0,
        reviewer: 'codex',
      },
      tasks: { checked: 0, passed: 0, missing: [] },
    }
    const summaryCalls: string[][] = []
    let holdSummaries = true
    let releaseSummaries: (() => void) | undefined
    const harness = routeHarness(new Map([['s1', cwd]]), {
      summaries(_workspace, changes) {
        summaryCalls.push([...changes])
        if (!holdSummaries) return Promise.resolve({ 'add-auth': review })
        return new Promise((resolve) => {
          releaseSummaries = () => resolve({ 'add-auth': review })
        })
      },
    })
    let markProposalRead!: () => void
    const proposalReadStarted = new Promise<void>((resolve) => {
      markProposalRead = resolve
    })
    let releaseProposal: (() => void) | undefined
    const actualReadFile = actualFs.readFile as (...args: unknown[]) => Promise<unknown>
    readFileMock.mockImplementation((...args: unknown[]) => {
      if (String(args[0]) === join(cwd, 'openspec', 'changes', 'add-auth', 'proposal.md')) {
        markProposalRead()
        return new Promise((resolve) => {
          releaseProposal = () => resolve(actualReadFile(...args))
        })
      }
      return actualReadFile(...args)
    })
    try {
      const children = spawnQueue()
      const pending = harness.route.fetch(
        new Request(`http://localhost${CHANGES_ROUTE}?session=s1&row=add-auth`, { method: 'GET' }),
      )
      complete(
        children[0],
        0,
        listOutput(cwd, [
          { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
        ]),
      )
      await proposalReadStarted
      expect(summaryCalls).toEqual([['add-auth']])
      releaseSummaries?.()
      releaseProposal?.()
      const response = await pending
      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        row: { review?: unknown }
        reviewAvailable?: boolean
      }
      expect(body.row.review).toEqual(review)
      expect(body.reviewAvailable).toBe(true)
    } finally {
      holdSummaries = false
      releaseSummaries?.()
      releaseProposal?.()
      readFileMock.mockImplementation((...args: unknown[]) => actualReadFile(...args))
    }
  })

  it('keeps the archive producer index across one active-row update', async () => {
    const cwd = workspace(true)
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    writeChange(cwd, '2026-10-27-old', { specs: { alpha: '# Old\n' } }, true)
    mkdirSync(join(cwd, 'openspec', 'specs', 'alpha'), { recursive: true })
    writeFileSync(
      join(cwd, 'openspec', 'specs', 'alpha', 'spec.md'),
      '# Alpha\n\n## Purpose\n\nDoes alpha.\n',
    )
    const harness = routeHarness(new Map([['s1', cwd]]))
    const rows = (): string =>
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
        {
          name: '2026-10-27-old',
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete',
          archived: true,
        },
      ])

    const inventoryRead = spawnQueue()
    const inventory = harness.request(SPECS_ROUTE, '?session=s1')
    expect(inventoryRead).toHaveLength(2)
    complete(inventoryRead[0], 0, specsOutput(cwd, [{ id: 'alpha', requirementCount: 1 }]))
    complete(inventoryRead[1], 0, rows())
    expect(((await (await inventory).json()) as { version?: number }).version).toBe(0)
    const scans = archiveAccess().length
    expect(scans).toBeGreaterThan(0)

    // One saved active change re-reads its row and advances the version.
    const rowRead = spawnQueue()
    const row = harness.request(CHANGES_ROUTE, '?session=s1&row=add-auth&fresh=1&version=0')
    complete(rowRead[0], 0, rows())
    expect(((await (await row).json()) as { version?: number }).version).toBe(1)
    expect(archiveAccess()).toHaveLength(scans)

    const servedRead = spawnQueue()
    const served = harness.request(SPECS_ROUTE, '?session=s1')
    // The accepted capability inventory is independent of an active-row save
    // and stays retained; only the archive/membership rows need a CLI read.
    expect(servedRead).toHaveLength(1)
    complete(servedRead[0], 0, rows())
    expect(((await (await served).json()) as { version?: number }).version).toBe(1)
    // The row update could not touch the archive tree: the scan is not repeated.
    expect(archiveAccess()).toHaveLength(scans)
  })

  it('drops retained totals and refreshes the archive preview after a forced Changes refresh', async () => {
    const cwd = workspace(true)
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nOld active.\n' })
    writeChange(cwd, '2026-10-01-old', { proposal: '# Why\n\nOld archived.\n' }, true)
    const harness = routeHarness(new Map([['s1', cwd]]))

    // Warm active membership, both totals, archive cards and the specs inventory.
    const warmActive = spawnQueue()
    const active = harness.request(CHANGES_ROUTE, '?session=s1&active=1')
    expect(warmActive).toHaveLength(1)
    complete(
      warmActive[0] as FakeChild,
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 1, totalTasks: 2, status: 'in-progress' },
      ]),
    )
    expect(((await (await active).json()) as { version: number }).version).toBe(0)

    const warmTotals = spawnQueue()
    const totals = harness.request(CHANGES_ROUTE, '?session=s1&totals=1')
    expect(warmTotals).toHaveLength(2)
    complete(
      warmTotals[0] as FakeChild,
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 1, totalTasks: 2, status: 'in-progress' },
        {
          name: '2026-10-01-old',
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete',
          archived: true,
        },
      ]),
    )
    complete(
      warmTotals[1] as FakeChild,
      0,
      specsOutput(cwd, [{ id: 'alpha', requirementCount: 1 }]),
    )
    expect(((await (await totals).json()) as { counts: unknown }).counts).toEqual({
      active: 1,
      archived: 1,
      capabilities: 1,
    })
    const warmArchive = await harness.request(CHANGES_ROUTE, '?session=s1&archive=1')
    expect(((await warmArchive.json()) as { version: number }).version).toBe(0)

    // The active change is archived externally: only the filesystem and CLI know.
    rmSync(join(cwd, 'openspec', 'changes', 'add-auth'), { recursive: true, force: true })
    writeChange(cwd, '2026-12-14-add-auth', { proposal: '# Why\n\nNewly archived.\n' }, true)
    const archivedRows = listOutput(cwd, [
      {
        name: '2026-10-01-old',
        completedTasks: 1,
        totalTasks: 1,
        status: 'complete',
        archived: true,
      },
      {
        name: '2026-12-14-add-auth',
        completedTasks: 2,
        totalTasks: 2,
        status: 'complete',
        archived: true,
      },
    ])

    // A forced no-version Refresh advances the version and reports unknown totals,
    // never the retained pre-refresh rows or capabilities as confirmed.
    const forced = spawnQueue()
    const activeRefresh = harness.request(CHANGES_ROUTE, '?session=s1&active=1&fresh=1')
    expect(forced).toHaveLength(1)
    complete(forced[0] as FakeChild, 0, listOutput(cwd, []))
    const refreshBody = (await (await activeRefresh).json()) as {
      changes: unknown[]
      counts: unknown
      pending: string[]
      version: number
    }
    expect(refreshBody.version).toBe(1)
    expect(refreshBody.changes).toEqual([])
    expect(refreshBody.pending).toEqual(['archive', 'specs'])
    expect(refreshBody.counts).toEqual({ active: 0, archived: 0, capabilities: 0 })

    // The empty preview re-runs list --all at the new version and reads its cards.
    const previewRead = spawnQueue()
    const preview = harness.request(CHANGES_ROUTE, '?session=s1&preview=1')
    expect(previewRead).toHaveLength(1)
    complete(previewRead[0] as FakeChild, 0, archivedRows)
    const previewBody = (await (await preview).json()) as {
      archived: Array<{ name: string; summary: string }>
      counts: { archived: number; capabilities?: number }
      version: number
    }
    expect(previewBody.version).toBe(1)
    expect(previewBody.archived.map((row) => row.name)).toEqual([
      '2026-12-14-add-auth',
      '2026-10-01-old',
    ])
    expect(previewBody.counts.archived).toBe(2)
    expect(previewBody.counts.capabilities).toBeUndefined()

    // Totals now confirm the new inventory instead of reusing version 0.
    const totalsRead = spawnQueue()
    const refreshedTotals = harness.request(CHANGES_ROUTE, '?session=s1&totals=1')
    expect(totalsRead).toHaveLength(1)
    complete(
      totalsRead[0] as FakeChild,
      0,
      specsOutput(cwd, [{ id: 'alpha', requirementCount: 1 }]),
    )
    const totalsBody = (await (await refreshedTotals).json()) as {
      counts: unknown
      version: number
    }
    expect(totalsBody.version).toBe(1)
    expect(totalsBody.counts).toEqual({ active: 0, archived: 2, capabilities: 1 })
  })

  it('loads the missing totals after paint without enriching the archive', async () => {
    const cwd = workspace(true)
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    writeChange(cwd, '2026-10-01-old', { proposal: '# Why\n\nOldest.\n' }, true)
    writeChange(cwd, '2026-10-05-newest', { proposal: '# Why\n\nNewest.\n' }, true)
    const harness = routeHarness(new Map([['s1', cwd]]))

    const first = spawnQueue()
    const active = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1&active=1`, { method: 'GET' }),
    )
    complete(
      first[0],
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
      ]),
    )
    const activeBody = (await (await active).json()) as {
      counts: unknown
      pending: string[]
      archived: unknown[]
    }
    expect(activeBody.counts).toMatchObject({ active: 1, archived: 0, capabilities: 0 })
    expect(activeBody.pending).toEqual(['archive', 'specs'])
    expect(execFileMock).not.toHaveBeenCalled()

    const totalsRead = spawnQueue()
    const totals = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1&totals=1`, { method: 'GET' }),
    )
    expect(totalsRead).toHaveLength(2)
    complete(
      totalsRead[0],
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
        {
          name: '2026-10-01-old',
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete',
          archived: true,
        },
        {
          name: '2026-10-05-newest',
          completedTasks: 2,
          totalTasks: 2,
          status: 'complete',
          archived: true,
        },
      ]),
    )
    complete(totalsRead[1], 0, specsOutput(cwd, [{ id: 'alpha', requirementCount: 3 }]))
    const totalsBody = (await (await totals).json()) as { counts: unknown; pending: string[] }
    expect(totalsBody.counts).toEqual({ active: 1, archived: 2, capabilities: 1 })
    expect(totalsBody.pending).toEqual([])
    // Counting the archive reuses the CLI rows; only opening Archive enriches cards.
    expect(execFileMock).not.toHaveBeenCalled()
    expect(spawnedCommands()).toEqual([
      ['list', '--json'],
      ['list', '--all', '--json'],
      ['list', '--specs', '--json'],
    ])
    // Reading both totals counts rows only; no archive directory is walked.
    expect(archiveAccess()).toEqual([])

    const archiveRead = spawnQueue()
    const archive = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1&archive=1`, { method: 'GET' }),
    )
    expect(archiveRead).toHaveLength(0)
    const archiveBody = (await (await archive).json()) as {
      archived: Array<{ name: string; summary: string }>
      counts: unknown
    }
    // The CLI order is preserved; the client sorts the archive newest first.
    expect(archiveBody.archived.map((row) => row.name)).toEqual([
      '2026-10-01-old',
      '2026-10-05-newest',
    ])
    expect(archiveBody.counts).toEqual({ active: 1, archived: 2, capabilities: 1 })
    // The archive cards now read their files and their Git provenance.
    expect(execFileMock).toHaveBeenCalled()
  })

  it('returns the empty active list before any archive or total read', async () => {
    const cwd = workspace(true)
    for (const day of ['01', '02', '03', '04', '05']) {
      writeChange(cwd, `2026-10-${day}-old-${day}`, { proposal: `# Why\n\nDay ${day}.\n` }, true)
    }
    const harness = routeHarness(new Map([['s1', cwd]]))
    const children = spawnQueue()
    const pending = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1&active=1`, { method: 'GET' }),
    )
    expect(children).toHaveLength(1)
    complete(children[0], 0, listOutput(cwd, []))
    const response = await pending
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      changes: unknown[]
      archived: unknown[]
      counts: unknown
      pending: string[]
    }
    // The confirmed empty list answers alone; the preview and totals are later
    // reads, so the first paint waits for neither.
    expect(body.changes).toEqual([])
    expect(body.archived).toEqual([])
    expect(body.pending).toEqual(['archive', 'specs'])
    expect(children).toHaveLength(1)
    expect(archiveAccess()).toEqual([])
  })

  it('reads exactly the three newest archived cards for the empty preview', async () => {
    const cwd = workspace(true)
    const days = ['01', '02', '03', '04', '05']
    for (const day of days) {
      writeChange(cwd, `2026-10-${day}-old-${day}`, { proposal: `# Why\n\nDay ${day}.\n` }, true)
    }
    const harness = routeHarness(new Map([['s1', cwd]]))
    const children = spawnQueue()
    const pending = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1&preview=1`, { method: 'GET' }),
    )
    expect(children).toHaveLength(1)
    complete(
      children[0],
      0,
      listOutput(
        cwd,
        days.map((day) => ({
          name: `2026-10-${day}-old-${day}`,
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete' as const,
          archived: true,
        })),
      ),
    )
    const response = await pending
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      changes: unknown[]
      archived: Array<{ name: string; summary: string }>
      counts: { archived: number }
      pending: string[]
    }
    expect(body.changes).toEqual([])
    expect(body.archived.map((row) => row.name)).toEqual([
      '2026-10-05-old-05',
      '2026-10-04-old-04',
      '2026-10-03-old-03',
    ])
    expect(body.archived[0]?.summary).toBe('Day 05.')
    expect(body.counts.archived).toBe(5)
    // Exactly the three newest cards' proposal files were read under the archive.
    const accessed = archiveAccess()
    expect(accessed.map((path) => basename(path))).toEqual([
      'proposal.md',
      'proposal.md',
      'proposal.md',
    ])
    expect(accessed.map((path) => basename(dirname(path))).sort()).toEqual([
      '2026-10-03-old-03',
      '2026-10-04-old-04',
      '2026-10-05-old-05',
    ])
  })

  it('reads every archived card for the empty preview when fewer than three exist', async () => {
    const cwd = workspace(true)
    writeChange(cwd, '2026-10-01-old-a', { proposal: '# Why\n\nOnly one.\n' }, true)
    writeChange(cwd, '2026-10-02-old-b', { proposal: '# Why\n\nOnly two.\n' }, true)
    const harness = routeHarness(new Map([['s1', cwd]]))
    const children = spawnQueue()
    const pending = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1&preview=1`, { method: 'GET' }),
    )
    complete(
      children[0],
      0,
      listOutput(cwd, [
        {
          name: '2026-10-01-old-a',
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete',
          archived: true,
        },
        {
          name: '2026-10-02-old-b',
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete',
          archived: true,
        },
      ]),
    )
    const body = (await (await pending).json()) as { archived: Array<{ name: string }> }
    expect(body.archived.map((row) => row.name)).toEqual(['2026-10-02-old-b', '2026-10-01-old-a'])
    expect(archiveAccess()).toHaveLength(2)
  })

  it('counts each family alone so a failing inventory keeps the archive total', async () => {
    const cwd = workspace(true)
    writeChange(cwd, '2026-10-01-old', { proposal: '# Why\n\nOld.\n' }, true)
    const harness = routeHarness(new Map([['s1', cwd]]))

    const archiveChildren = spawnQueue()
    const archivePending = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1&totals=1&segment=archive`, {
        method: 'GET',
      }),
    )
    expect(archiveChildren).toHaveLength(1)
    complete(
      archiveChildren[0],
      0,
      listOutput(cwd, [
        {
          name: '2026-10-01-old',
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete',
          archived: true,
        },
      ]),
    )
    const archiveBody = await (await archivePending).json()
    expect(archiveBody.counts).toEqual({ archived: 1 })
    expect(spawnedCommands()).toEqual([['list', '--all', '--json']])
    // The archive counter reads the CLI rows only; Archive has not opened.
    expect(archiveAccess()).toEqual([])

    // The Specs family fails on its own; the archive count above is untouched.
    const specsChildren = spawnQueue()
    const specsPending = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1&totals=1&segment=specs`, {
        method: 'GET',
      }),
    )
    expect(specsChildren).toHaveLength(1)
    complete(specsChildren[0], 1, '', 'inventory unavailable')
    const specsResponse = await specsPending
    expect(specsResponse.status).toBe(500)
    await expect(specsResponse.json()).resolves.toMatchObject({
      error: '`openspec list --specs` failed: inventory unavailable',
    })
    expect(
      spawnedCommands().filter((command) => command[1] === '--all' || command[1] === '--specs'),
    ).toEqual([
      ['list', '--all', '--json'],
      ['list', '--specs', '--json'],
    ])
    // Both counter reads stay off the archive directory.
    expect(archiveAccess()).toEqual([])
  })

  it('keeps the active read failures readable and the no-root refusal CLI-free', async () => {
    const harness = routeHarness(new Map([['s1', workspace(true)]]))
    const malformed = spawnQueue()
    const malformedPending = harness.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1&active=1`, { method: 'GET' }),
    )
    complete(malformed[0], 0, 'not json')
    const malformedResponse = await malformedPending
    expect(malformedResponse.status).toBe(500)
    await expect(malformedResponse.json()).resolves.toMatchObject({ error: MALFORMED_MESSAGE })

    const rootless = routeHarness(new Map([['s1', workspace(false)]]))
    const noRoot = await rootless.route.fetch(
      new Request(`http://localhost${CHANGES_ROUTE}?session=s1&active=1`, { method: 'GET' }),
    )
    expect(noRoot.status).toBe(500)
    await expect(noRoot.json()).resolves.toMatchObject({
      error: NO_LOCAL_ROOT_MESSAGE,
      code: 'root',
    })
    expect(spawnMock).toHaveBeenCalledTimes(1)
  })

  it('bounds the active list read with the same timeout as the full list', async () => {
    vi.useFakeTimers()
    execFileMock.mockImplementation(
      (_file: string, _args: string[], _options: unknown, callback: (error: null) => void) => {
        callback(null)
      },
    )
    try {
      const cwd = workspace(true)
      const harness = routeHarness(new Map([['s1', cwd]]))
      const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
      spawnQueue()
      const pending = harness.route.fetch(
        new Request(`http://localhost${CHANGES_ROUTE}?session=s1&active=1`, { method: 'GET' }),
      )
      await vi.advanceTimersByTimeAsync(LIST_TIMEOUT_MS)
      const response = await pending
      expect(response.status).toBe(500)
      await expect(response.json()).resolves.toMatchObject({ error: TIMEOUT_MESSAGE })
      kill.mockRestore()
    } finally {
      vi.useRealTimers()
    }
  })

  it('registers nothing on a host without the connection fetch registry', () => {
    const ctx = {
      get() {
        return undefined
      },
    }
    expect(() => registerChangeRoute(ctx as never, testRuntime(), testContextStatus)).not.toThrow()
  })
})

describe('archive runner', () => {
  it('runs one bounded archive command and resolves on success', async () => {
    const cwd = workspace(true)
    const children = spawnQueue()
    const pending = archiveWorkspaceChange(cwd, 'add-auth')
    complete(children[0], 0, 'archived\n')
    await expect(pending).resolves.toBeUndefined()
    const call = spawnMock.mock.calls[0]
    expect(call?.[0]).toBe(process.execPath)
    expect(call?.[2]).toMatchObject({ cwd })
    const commandline = ((call?.[1] as string[] | undefined) ?? []).join(' ')
    expect(commandline).toContain('archive')
    expect(commandline).toContain('add-auth')
    expect(commandline).toContain('--yes')
  })

  it('keeps an in-flight archive on its acquired executable after the selection changes', async () => {
    const cwd = workspace(true)
    const children = spawnQueue()
    const pending = archiveWorkspaceChange(cwd, 'add-auth')
    expect(spawnMock).toHaveBeenCalledTimes(1)
    expect(spawnMock.mock.calls[0]?.[0]).toBe(process.execPath)
    invalidateOpenSpecCli()
    complete(children[0], 0, 'archived\n')
    await expect(pending).resolves.toBeUndefined()
    expect(spawnMock).toHaveBeenCalledTimes(1)
  })

  it('refuses a percent-expansion name before spawning', async () => {
    const cwd = workspace(true)
    spawnQueue()
    await expect(archiveWorkspaceChange(cwd, 'a%DSH_REVIEW_SUFFIX%')).rejects.toThrow(
      /cannot be passed to the CLI safely/u,
    )
    expect(spawnMock).not.toHaveBeenCalled()
  })
})
