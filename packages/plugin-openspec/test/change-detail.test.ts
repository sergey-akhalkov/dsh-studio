import { EventEmitter } from 'node:events'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  parseArchivedDeltas,
  REQUIREMENTS_MALFORMED_MESSAGE,
  listWorkspaceCapabilityRows as runListWorkspaceCapabilityRows,
  readWorkspaceCapability as runReadWorkspaceCapability,
  readWorkspaceChange as runReadWorkspaceChange,
  unreportedArchivedChangeMessage,
  unreportedCapabilityMessage,
  unreportedChangeMessage,
} from '../src/host/change-detail.ts'
import {
  artifactReadMessage,
  CAPABILITIES_MALFORMED_MESSAGE,
  NO_LOCAL_ROOT_MESSAGE,
  OUTSIDE_ROOT_MESSAGE,
  listWorkspaceCapabilities as runListWorkspaceCapabilities,
  readWorkspaceChangeRows as runReadWorkspaceChangeRows,
} from '../src/host/change-list.ts'
import { withOpenSpecCli } from '../src/host/cli-context.ts'
import {
  CHANGE_DETAIL_ROUTE,
  CHANGES_ROUTE,
  canonicalWorkspace,
  registerChangeRoute,
  SPECS_ROUTE,
  workspaceIdentity,
} from '../src/host/index.ts'
import { ReviewGate } from '../src/host/review-gate.ts'
import { WORKSPACE_READ_ENTRIES_MAX, WorkspaceReads } from '../src/host/workspace-reads.ts'
import { testRuntime, withoutRuntimeMetadata } from './helpers/runtime.ts'

const SELECTION = {
  executable: process.execPath,
  version: '2.4.2',
  source: 'managed' as const,
  generation: 1,
}

const listWorkspaceCapabilityRows = (...args: Parameters<typeof runListWorkspaceCapabilityRows>) =>
  withOpenSpecCli(SELECTION, () => runListWorkspaceCapabilityRows(...args))

const readWorkspaceCapability = (...args: Parameters<typeof runReadWorkspaceCapability>) =>
  withOpenSpecCli(SELECTION, () => runReadWorkspaceCapability(...args))

const readWorkspaceChange = (...args: Parameters<typeof runReadWorkspaceChange>) =>
  withOpenSpecCli(SELECTION, () => runReadWorkspaceChange(...args))

const listWorkspaceCapabilities = (...args: Parameters<typeof runListWorkspaceCapabilities>) =>
  withOpenSpecCli(SELECTION, () => runListWorkspaceCapabilities(...args))

const readWorkspaceChangeRows = (...args: Parameters<typeof runReadWorkspaceChangeRows>) =>
  withOpenSpecCli(SELECTION, () => runReadWorkspaceChangeRows(...args))

const { spawnMock, execFileMock } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  execFileMock: vi.fn(),
}))
vi.mock('node:child_process', () => ({ spawn: spawnMock, execFile: execFileMock }))

class FakeStream extends EventEmitter {
  setEncoding(): void {}
}

class FakeChild extends EventEmitter {
  readonly pid = 4242
  readonly stdout = new FakeStream()
  readonly stderr = new FakeStream()
}

const temporary: string[] = []

function temporaryDirectory(prefix: string): string {
  // The plugin canonicalizes the workspace, so expectations must name the same
  // spelling: a 8.3 or junction temp path would otherwise mismatch the report.
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)))
  temporary.push(directory)
  return directory
}

function workspace(withRoot = true): string {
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
}

function listOutput(root: string, rows: readonly CliRow[]): string {
  return JSON.stringify({
    changes: rows.map((entry) => ({
      name: entry.name,
      completedTasks: entry.completedTasks,
      totalTasks: entry.totalTasks,
      status: entry.status,
      lastModified: '2026-11-05T00:00:00.000Z',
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

function changeShowOutput(root: string, deltas: readonly unknown[]): string {
  return JSON.stringify({
    id: 'change',
    deltas,
    root: { path: root, source: 'nearest' },
  })
}

function specShowOutput(
  root: string,
  id: string,
  overview: string,
  requirements: readonly unknown[],
): string {
  return JSON.stringify({
    id,
    overview,
    requirementCount: requirements.length,
    requirements,
    root: { path: root, source: 'nearest' },
  })
}

function statusOutput(root: string, name: string, taskPaths: readonly string[]): string {
  return JSON.stringify({
    changeName: name,
    planningHome: { root },
    artifactPaths: {
      tasks: { resolvedOutputPath: taskPaths[0] ?? '', existingOutputPaths: taskPaths },
    },
  })
}

interface RequirementFixture {
  readonly name: string
  readonly text: string
  readonly scenarios?: readonly { name: string; rawText: string }[]
}

function requirement(fixture: RequirementFixture): Record<string, unknown> {
  return {
    name: fixture.name,
    text: fixture.text,
    scenarios: fixture.scenarios ?? [],
  }
}

/** The CLI answer recorded per command, sorted by the first two words. */
type CliAnswer = { stdout: string; code?: number; stderr?: string } | undefined

/** Answer every spawned CLI call from a handler; runs after the spawn call returns. */
function autoCli(handler: (args: readonly string[]) => CliAnswer): void {
  spawnMock.mockImplementation((_file: string, args: readonly string[]) => {
    const child = new FakeChild()
    queueMicrotask(() => {
      const answer = handler(args)
      if (answer === undefined) {
        complete(child, 1, '', `unexpected openspec call: ${args.join(' ')}`)
        return
      }
      complete(child, answer.code ?? 0, answer.stdout, answer.stderr ?? '')
    })
    return child
  })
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

function complete(child: FakeChild, code: number | null, stdout = '', stderr = ''): void {
  if (stdout !== '') child.stdout.emit('data', stdout)
  if (stderr !== '') child.stderr.emit('data', stderr)
  child.emit('close', code)
}

interface ChangeFixture {
  readonly proposal?: string
  readonly design?: string
  readonly tasks?: string
  readonly specs?: Readonly<Record<string, string>>
  readonly nestedTasks?: Readonly<Record<string, string>>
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
  for (const [path, body] of Object.entries(fixture.nestedTasks ?? {})) {
    const file = join(changeDirectory, 'tasks', path)
    mkdirSync(join(changeDirectory, 'tasks'), { recursive: true })
    writeFileSync(file, body)
  }
  return changeDirectory
}

/** Write one accepted capability spec under the workspace's own OpenSpec root. */
function writeSpec(directory: string, id: string, body: string): string {
  const capabilityDirectory = join(directory, 'openspec', 'specs', id)
  mkdirSync(capabilityDirectory, { recursive: true })
  const file = join(capabilityDirectory, 'spec.md')
  writeFileSync(file, body)
  return file
}

/** Link one directory portably; a Windows junction needs no admin privilege. */
function directoryLink(target: string, path: string): void {
  symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir')
}

/** Deterministic mtimes for the last-modified assertions. */
const AT_10 = '2026-11-05T10:00:00.000Z'
const AT_11 = '2026-11-05T11:00:00.000Z'
const AT_12 = '2026-11-05T12:00:00.000Z'
const AT_13 = '2026-11-05T13:00:00.000Z'
const AT_14 = '2026-11-05T14:00:00.000Z'

/** Stamp one existing fixture file with a deterministic mtime. */
function setModified(path: string, iso: string): void {
  const time = new Date(iso)
  utimesSync(path, time, time)
}

function gitOutput(commits: readonly { short: string; paths: readonly string[] }[]): string {
  return commits
    .map(
      (commit) =>
        `\0${commit.short}\t2026-11-01T10:00:00+03:00\tcommit ${commit.short}\n${commit.paths.join('\n')}\n`,
    )
    .join('')
}

function serveGit(output: string): void {
  execFileMock.mockImplementation(
    (
      _file: string,
      _args: string[],
      _options: unknown,
      callback: (error: null, stdout: string) => void,
    ) => {
      callback(null, output)
    },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  execFileMock.mockImplementation(
    (_file: string, _args: string[], _options: unknown, callback: (error: Error) => void) => {
      callback(new Error('not a git repository'))
    },
  )
})

afterEach(() => {
  vi.unstubAllEnvs()
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('active change detail', () => {
  it('reads every artifact, structured deltas, task files and progress', async () => {
    const cwd = workspace()
    const directory = writeChange(cwd, 'add-auth', {
      proposal: '# Proposal\n\n## Why\n\nAdds authentication for operators.\n',
      design: '# Design\n',
      tasks: '- [x] one\n- [ ] two\n',
      specs: { zeta: '# Zeta\n', alpha: '# Alpha\n' },
    })
    setModified(join(directory, 'proposal.md'), AT_10)
    setModified(join(directory, 'design.md'), AT_11)
    setModified(join(directory, 'tasks.md'), AT_12)
    setModified(join(directory, 'specs', 'alpha', 'spec.md'), AT_13)
    setModified(join(directory, 'specs', 'zeta', 'spec.md'), AT_14)
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--all') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 1, totalTasks: 2, status: 'in-progress' },
          ]),
        }
      }
      if (command[0] === 'show') {
        expect(command).toEqual(['show', 'add-auth', '--json', '--type', 'change'])
        return {
          stdout: changeShowOutput(cwd, [
            {
              spec: 'alpha',
              operation: 'ADDED',
              description: 'Add requirement',
              requirements: [
                requirement({
                  name: 'One',
                  text: 'The system SHALL do one thing.',
                  scenarios: [{ name: 'Works', rawText: '- **WHEN** x\n- **THEN** y' }],
                }),
              ],
            },
            {
              spec: 'zeta',
              operation: 'MODIFIED',
              description: 'Modify requirement',
              requirements: [requirement({ name: 'Two', text: 'The system MUST do two.' })],
            },
          ]),
        }
      }
      if (command[0] === 'status') {
        return { stdout: statusOutput(cwd, 'add-auth', [join(directory, 'tasks.md')]) }
      }
      return undefined
    })
    const change = await readWorkspaceChange(cwd, 'add-auth')
    expect(change).toMatchObject({
      name: 'add-auth',
      status: 'in-progress',
      phase: 'planning',
      completedTasks: 1,
      totalTasks: 2,
      archived: false,
      archivedAt: null,
      summary: 'Adds authentication for operators.',
      modified: AT_14,
      presence: { proposal: true, design: true, tasks: true, specs: 2 },
      artifacts: { proposal: '# Proposal\n\n## Why\n\nAdds authentication for operators.\n' },
    })
    expect(change.specs.map((spec) => spec.capability)).toEqual(['alpha', 'zeta'])
    expect(change.deltas).toEqual([
      {
        capability: 'alpha',
        operation: 'ADDED',
        requirements: [
          {
            name: 'One',
            text: 'The system SHALL do one thing.',
            scenarios: [{ name: 'Works', rawText: '- **WHEN** x\n- **THEN** y' }],
          },
        ],
      },
      {
        capability: 'zeta',
        operation: 'MODIFIED',
        requirements: [{ name: 'Two', text: 'The system MUST do two.', scenarios: [] }],
      },
    ])
    expect(change.taskFiles).toEqual([
      {
        path: 'openspec/changes/add-auth/tasks.md',
        body: '- [x] one\n- [ ] two\n',
        modified: expect.any(String),
      },
    ])
    expect(change.commit).toBeNull()
  })

  it('groups consecutive CLI requirements for one capability and operation', async () => {
    const cwd = workspace()
    const directory = writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nGrouped.\n',
      tasks: '- [ ] one\n',
    })
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
          ]),
        }
      }
      if (command[0] === 'show') {
        return {
          stdout: changeShowOutput(cwd, [
            {
              spec: 'alpha',
              operation: 'ADDED',
              requirements: [requirement({ name: 'One', text: 'A' })],
            },
            {
              spec: 'alpha',
              operation: 'ADDED',
              requirements: [requirement({ name: 'Two', text: 'B' })],
            },
            {
              spec: 'alpha',
              operation: 'RENAMED',
              description: 'Rename',
              rename: { from: 'Old', to: 'New' },
            },
          ]),
        }
      }
      if (command[0] === 'status') {
        return { stdout: statusOutput(cwd, 'add-auth', [join(directory, 'tasks.md')]) }
      }
      return undefined
    })
    const change = await readWorkspaceChange(cwd, 'add-auth')
    expect(change.deltas).toEqual([
      {
        capability: 'alpha',
        operation: 'ADDED',
        requirements: [
          { name: 'One', text: 'A', scenarios: [] },
          { name: 'Two', text: 'B', scenarios: [] },
        ],
      },
      {
        capability: 'alpha',
        operation: 'RENAMED',
        requirements: [],
        rename: { from: 'Old', to: 'New' },
      },
    ])
  })

  it('reads a nested task file the status command reports', async () => {
    const cwd = workspace()
    const directory = writeChange(cwd, 'add-auth', {
      tasks: '- [ ] one\n',
      nestedTasks: { '1.md': '- [x] nested\n' },
    })
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 2, status: 'in-progress' },
          ]),
        }
      }
      if (command[0] === 'show') return { stdout: changeShowOutput(cwd, []) }
      if (command[0] === 'status') {
        return {
          stdout: statusOutput(cwd, 'add-auth', [
            join(directory, 'tasks.md'),
            join(directory, 'tasks', '1.md'),
          ]),
        }
      }
      return undefined
    })
    const change = await readWorkspaceChange(cwd, 'add-auth')
    expect(change.taskFiles.map((file) => file.path)).toEqual([
      'openspec/changes/add-auth/tasks.md',
      'openspec/changes/add-auth/tasks/1.md',
    ])
  })

  it('returns workspace-relative task paths when the workspace is a junction', async () => {
    const real = workspace()
    const directory = writeChange(real, 'add-auth', {
      proposal: '# Why\n\nJunction.\n',
      tasks: '- [ ] one\n',
    })
    const link = join(temporaryDirectory('openspec-junction-'), 'ws')
    directoryLink(real, link)
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(link, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
          ]),
        }
      }
      if (command[0] === 'show') return { stdout: changeShowOutput(link, []) }
      if (command[0] === 'status') {
        return { stdout: statusOutput(link, 'add-auth', [join(directory, 'tasks.md')]) }
      }
      return undefined
    })
    const change = await readWorkspaceChange(link, 'add-auth')
    expect(change.taskFiles.map((file) => file.path)).toEqual([
      'openspec/changes/add-auth/tasks.md',
    ])
  })

  it('opens a change without a proposal and skips the structured-delta read', async () => {
    const cwd = workspace()
    writeChange(cwd, 'scaffold', { tasks: '- [ ] one\n' })
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            { name: 'scaffold', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
          ]),
        }
      }
      if (command[0] === 'status') return { stdout: statusOutput(cwd, 'scaffold', []) }
      return undefined
    })
    const change = await readWorkspaceChange(cwd, 'scaffold')
    expect(change.deltas).toEqual([])
    expect(change.artifacts.proposal).toBeNull()
    const showCalls = spawnMock.mock.calls.filter((call) => commandOf(call[1]).at(0) === 'show')
    expect(showCalls).toEqual([])
  })

  it('accepts a description-only CLI delta from the proposal fallback', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nProse only.\n', tasks: '- [ ] one\n' })
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
          ]),
        }
      }
      if (command[0] === 'show') {
        return {
          stdout: changeShowOutput(cwd, [
            { spec: 'alpha', operation: 'ADDED', description: 'Add a feature' },
          ]),
        }
      }
      if (command[0] === 'status') return { stdout: statusOutput(cwd, 'add-auth', []) }
      return undefined
    })
    const change = await readWorkspaceChange(cwd, 'add-auth')
    expect(change.deltas).toEqual([{ capability: 'alpha', operation: 'ADDED', requirements: [] }])
  })

  it('passes the explicit --type change so a name shared with a capability is unambiguous', async () => {
    const cwd = workspace()
    writeSpec(cwd, 'same', '# Same\n\n## Purpose\n\nCapability.\n')
    writeChange(cwd, 'same', { proposal: '# Why\n\nSame name.\n', tasks: '- [ ] one\n' })
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            { name: 'same', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
          ]),
        }
      }
      if (command[0] === 'show') return { stdout: changeShowOutput(cwd, []) }
      if (command[0] === 'status') return { stdout: statusOutput(cwd, 'same', []) }
      return undefined
    })
    await readWorkspaceChange(cwd, 'same')
    const showCall = spawnMock.mock.calls.find((call) => commandOf(call[1]).at(0) === 'show')
    expect(showCall).toBeDefined()
    expect(commandOf(showCall?.[1] as string[])).toEqual([
      'show',
      'same',
      '--json',
      '--type',
      'change',
    ])
  })

  it('refuses an active name that only the archived list reports', async () => {
    const cwd = workspace()
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            {
              name: '2026-10-27-add-auth',
              completedTasks: 1,
              totalTasks: 1,
              status: 'complete',
              archived: true,
            },
          ]),
        }
      }
      return undefined
    })
    await expect(readWorkspaceChange(cwd, '2026-10-27-add-auth')).rejects.toThrow(
      unreportedChangeMessage('2026-10-27-add-auth'),
    )
  })

  it('refuses a traversal-shaped name even when the CLI reports it', async () => {
    const cwd = workspace()
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            { name: '../add-auth', completedTasks: 0, totalTasks: 0, status: 'no-tasks' },
          ]),
        }
      }
      return undefined
    })
    await expect(readWorkspaceChange(cwd, '../add-auth')).rejects.toThrow(OUTSIDE_ROOT_MESSAGE)
  })

  it('refuses a change directory that links outside the OpenSpec root', async () => {
    const cwd = workspace()
    const outside = temporaryDirectory('openspec-outside-')
    writeFileSync(join(outside, 'proposal.md'), '# Outside\n')
    mkdirSync(join(cwd, 'openspec', 'changes'), { recursive: true })
    directoryLink(outside, join(cwd, 'openspec', 'changes', 'add-auth'))
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 0, status: 'no-tasks' },
          ]),
        }
      }
      return undefined
    })
    await expect(readWorkspaceChange(cwd, 'add-auth')).rejects.toThrow(OUTSIDE_ROOT_MESSAGE)
  })

  it('refuses a delta spec that links outside the OpenSpec root', async () => {
    const cwd = workspace()
    const outside = temporaryDirectory('openspec-outside-')
    writeFileSync(join(outside, 'spec.md'), '# Outside\n')
    const changeDirectory = writeChange(cwd, 'add-auth', { proposal: '# Why\n' })
    mkdirSync(join(changeDirectory, 'specs'), { recursive: true })
    directoryLink(outside, join(changeDirectory, 'specs', 'alpha'))
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 0, status: 'no-tasks' },
          ]),
        }
      }
      if (command[0] === 'show') return { stdout: changeShowOutput(cwd, []) }
      if (command[0] === 'status') return { stdout: statusOutput(cwd, 'add-auth', []) }
      return undefined
    })
    await expect(readWorkspaceChange(cwd, 'add-auth')).rejects.toThrow(OUTSIDE_ROOT_MESSAGE)
  })

  it('reports an unreadable artifact with its path and cause', async () => {
    const cwd = workspace()
    const directory = join(cwd, 'openspec', 'changes', 'add-auth')
    mkdirSync(join(directory, 'proposal.md'), { recursive: true })
    writeFileSync(join(directory, 'tasks.md'), '- [ ] one\n')
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
          ]),
        }
      }
      return undefined
    })
    const error = await readWorkspaceChange(cwd, 'add-auth').catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(Error)
    const message = (error as Error).message
    expect(message).toContain(artifactReadMessage(join(directory, 'proposal.md'), 'EISDIR'))
    expect(message).toContain('proposal.md')
  })

  it('resolves a same-named pair by the archived flag only', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nActive work.\n',
      specs: { alpha: '## ADDED Requirements\n\n### Requirement: Active\n\nActive text.\n' },
    })
    writeChange(
      cwd,
      'add-auth',
      {
        proposal: '# Why\n\nArchived work.\n',
        specs: { alpha: '## ADDED Requirements\n\n### Requirement: Archived\n\nArchived text.\n' },
      },
      true,
    )
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 0, status: 'no-tasks' },
            {
              name: 'add-auth',
              completedTasks: 4,
              totalTasks: 4,
              status: 'complete',
              archived: true,
            },
          ]),
        }
      }
      if (command[0] === 'show') {
        return {
          stdout: changeShowOutput(cwd, [
            {
              spec: 'alpha',
              operation: 'ADDED',
              requirements: [requirement({ name: 'Active', text: 'Active text.' })],
            },
          ]),
        }
      }
      if (command[0] === 'status') return { stdout: statusOutput(cwd, 'add-auth', []) }
      return undefined
    })
    const active = await readWorkspaceChange(cwd, 'add-auth')
    expect(active.archived).toBe(false)
    expect(active.summary).toBe('Active work.')
    expect(active.deltas[0]?.requirements[0]?.name).toBe('Active')
    const archived = await readWorkspaceChange(cwd, 'add-auth', true)
    expect(archived.archived).toBe(true)
    expect(archived.summary).toBe('Archived work.')
    expect(archived.deltas[0]?.requirements[0]?.name).toBe('Archived')
  })

  it('falls back to tasks.md when the status read fails', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nActive.\n',
      tasks: '- [x] one\n- [ ] two\n',
    })
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--all') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 1, totalTasks: 2, status: 'in-progress' },
          ]),
        }
      }
      if (command[0] === 'status') {
        return { stdout: '', code: 1, stderr: 'status unavailable' }
      }
      if (command[0] === 'show') return { stdout: changeShowOutput(cwd, []) }
      return undefined
    })
    const change = await readWorkspaceChange(cwd, 'add-auth')
    expect(change.taskFiles.map((file) => file.path)).toEqual([
      'openspec/changes/add-auth/tasks.md',
    ])
    expect(change.taskFiles[0]?.body).toContain('- [ ] two')
  })

  it('fails the read when the structured show command fails', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--all') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 0, status: 'no-tasks' },
          ]),
        }
      }
      if (command[0] === 'status') return { stdout: statusOutput(cwd, 'add-auth', []) }
      if (command[0] === 'show') return { stdout: '', code: 1, stderr: 'show unavailable' }
      return undefined
    })
    await expect(readWorkspaceChange(cwd, 'add-auth')).rejects.toThrow(
      '`openspec show --type change` failed: show unavailable',
    )
  })
})

describe('archived change detail', () => {
  it('reads an archived change with parsed deltas, its date and nested task files', async () => {
    const cwd = workspace()
    const directory = writeChange(
      cwd,
      '2026-10-27-add-admin',
      {
        proposal: '# Proposal\n\n## Why\n\nAdds the admin indicator.\n',
        design: '# Design\n',
        tasks: '- [x] one\n',
        nestedTasks: { '2.md': '- [ ] two\n' },
        specs: {
          admin: [
            '# Spec Delta',
            '',
            '## ADDED Requirements',
            '',
            '### Requirement: Admin status',
            '',
            'The system SHALL report status.',
            '',
            '#### Scenario: Elevated',
            '',
            '- **WHEN** token is high',
            '- **THEN** status is administrator',
            '',
            '## RENAMED Requirements',
            '',
            '- FROM: ### Requirement: Old name',
            '- TO: ### Requirement: New name',
            '',
          ].join('\n'),
        },
      },
      true,
    )
    setModified(join(directory, 'proposal.md'), AT_10)
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            {
              name: '2026-10-27-add-admin',
              completedTasks: 5,
              totalTasks: 5,
              status: 'complete',
              archived: true,
            },
          ]),
        }
      }
      return undefined
    })
    const change = await readWorkspaceChange(cwd, '2026-10-27-add-admin', true)
    expect(change).toMatchObject({
      name: '2026-10-27-add-admin',
      phase: 'archived',
      archived: true,
      archivedAt: '2026-10-27',
      completedTasks: 5,
      totalTasks: 5,
      summary: 'Adds the admin indicator.',
    })
    expect(change.deltas).toEqual([
      {
        capability: 'admin',
        operation: 'ADDED',
        requirements: [
          {
            name: 'Admin status',
            text: 'The system SHALL report status.',
            scenarios: [
              {
                name: 'Elevated',
                rawText: '- **WHEN** token is high\n- **THEN** status is administrator',
              },
            ],
          },
        ],
      },
      {
        capability: 'admin',
        operation: 'RENAMED',
        requirements: [],
        rename: { from: 'Old name', to: 'New name' },
      },
    ])
    expect(change.taskFiles.map((file) => file.path)).toEqual([
      'openspec/changes/archive/2026-10-27-add-admin/tasks.md',
      'openspec/changes/archive/2026-10-27-add-admin/tasks/2.md',
    ])
    expect(spawnMock).toHaveBeenCalledTimes(1)
  })

  it('parses a RENAMED delta in a file that also has added requirements', () => {
    const deltas = parseArchivedDeltas(
      'alpha',
      [
        '## ADDED Requirements',
        '',
        '### Requirement: New behavior',
        '',
        'The system SHALL work.',
        '',
        '#### Scenario: Works',
        '',
        '- **WHEN** x',
        '- **THEN** y',
        '',
        '## RENAMED Requirements',
        '',
        '* FROM: ### Requirement: Old name',
        '* TO: ### Requirement: New name',
        '',
      ].join('\n'),
    )
    expect(deltas[0]).toEqual({
      capability: 'alpha',
      operation: 'ADDED',
      requirements: [
        {
          name: 'New behavior',
          text: 'The system SHALL work.',
          scenarios: [{ name: 'Works', rawText: '- **WHEN** x\n- **THEN** y' }],
        },
      ],
    })
    expect(deltas[1]).toEqual({
      capability: 'alpha',
      operation: 'RENAMED',
      requirements: [],
      rename: { from: 'Old name', to: 'New name' },
    })
  })

  it('ignores headings inside a fenced example, including a shorter nested fence', () => {
    const deltas = parseArchivedDeltas(
      'alpha',
      [
        '## ADDED Requirements',
        '',
        '### Requirement: Real',
        '',
        'Real text with an example:',
        '',
        '````markdown',
        '```markdown',
        '### Requirement: Example only',
        '',
        '#### Scenario: Fake',
        '',
        '- **WHEN** fake',
        '```',
        '````',
        '',
        '### Requirement: Second',
        '',
        'Second text.',
        '',
      ].join('\n'),
    )
    expect(deltas).toHaveLength(1)
    expect(deltas[0]?.requirements.map((req) => req.name)).toEqual(['Real', 'Second'])
    expect(deltas[0]?.requirements[0]?.scenarios).toEqual([])
    expect(deltas[0]?.requirements[0]?.text).toContain('### Requirement: Example only')
  })

  it('keeps a subheading and its following content inside the requirement', () => {
    const deltas = parseArchivedDeltas(
      'alpha',
      [
        '## ADDED Requirements',
        '',
        '### Requirement: Bounded',
        '',
        'The system SHALL stay bounded.',
        '',
        '##### Limits',
        '',
        'The bound is described below.',
        '',
        '#### Scenario: Too large',
        '',
        '- **WHEN** the input is large',
        '- **THEN** the system refuses it',
        '',
      ].join('\n'),
    )
    const requirement = deltas[0]?.requirements[0]
    expect(requirement?.text).toContain('##### Limits')
    expect(requirement?.text).toContain('The bound is described below.')
    expect(requirement?.scenarios).toEqual([
      {
        name: 'Too large',
        rawText: '- **WHEN** the input is large\n- **THEN** the system refuses it',
      },
    ])
  })

  it('stops at an unsupported section instead of inheriting the operation', () => {
    const deltas = parseArchivedDeltas(
      'alpha',
      [
        '## ADDED Requirements',
        '',
        '### Requirement: Real',
        '',
        'Real text.',
        '',
        '## Notes',
        '',
        '### Requirement: Informational',
        '',
        'Not a delta requirement.',
        '',
      ].join('\n'),
    )
    expect(deltas).toHaveLength(1)
    expect(deltas[0]?.requirements.map((req) => req.name)).toEqual(['Real'])
  })

  it('recognizes a bullet-form requirement header in a REMOVED section', () => {
    const alone = parseArchivedDeltas(
      'alpha',
      '## REMOVED Requirements\n\n- ### Requirement: Old behavior\n',
    )
    expect(alone).toEqual([
      {
        capability: 'alpha',
        operation: 'REMOVED',
        requirements: [{ name: 'Old behavior', text: '', scenarios: [] }],
      },
    ])
    const mixed = parseArchivedDeltas(
      'alpha',
      [
        '## ADDED Requirements',
        '',
        '### Requirement: New behavior',
        '',
        'New text.',
        '',
        '## REMOVED Requirements',
        '',
        '* ### Requirement: Old behavior',
        '',
      ].join('\n'),
    )
    expect(mixed.map((delta) => delta.operation)).toEqual(['ADDED', 'REMOVED'])
    expect(mixed[1]?.requirements.map((req) => req.name)).toEqual(['Old behavior'])
  })

  it('keeps several requirements and one without scenarios', () => {
    const deltas = parseArchivedDeltas(
      'alpha',
      [
        '## MODIFIED Requirements',
        '',
        '### Requirement: First',
        '',
        'First text.',
        '',
        '#### Scenario: One',
        '',
        '- **WHEN** x',
        '- **THEN** y',
        '',
        '### Requirement: Second',
        '',
        'Second text MUST hold.',
        '',
      ].join('\n'),
    )
    expect(deltas).toHaveLength(1)
    expect(deltas[0]?.requirements.map((req) => req.name)).toEqual(['First', 'Second'])
    expect(deltas[0]?.requirements[1]?.scenarios).toEqual([])
  })

  it('falls back to the raw Markdown body when no section parses', async () => {
    const cwd = workspace()
    const body = '# Delta\n\nPlain prose, no delta section.\n'
    writeChange(cwd, '2026-10-27-plain', { specs: { alpha: body } }, true)
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            {
              name: '2026-10-27-plain',
              completedTasks: 1,
              totalTasks: 1,
              status: 'complete',
              archived: true,
            },
          ]),
        }
      }
      return undefined
    })
    const change = await readWorkspaceChange(cwd, '2026-10-27-plain', true)
    expect(change.deltas).toEqual([])
    expect(change.specs).toEqual([expect.objectContaining({ capability: 'alpha', body })])
  })

  it('reports a missing archive directory', async () => {
    const cwd = workspace()
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            {
              name: '2026-10-27-missing',
              completedTasks: 0,
              totalTasks: 0,
              status: 'no-tasks',
              archived: true,
            },
          ]),
        }
      }
      return undefined
    })
    await expect(readWorkspaceChange(cwd, '2026-10-27-missing', true)).rejects.toThrow(
      'the change directory is missing',
    )
  })

  it('refuses a name the archived list does not report', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 0, status: 'no-tasks' },
          ]),
        }
      }
      return undefined
    })
    await expect(readWorkspaceChange(cwd, 'add-auth', true)).rejects.toThrow(
      unreportedArchivedChangeMessage('add-auth'),
    )
  })

  it('refuses a traversal-shaped archived name even when reported', async () => {
    const cwd = workspace()
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            {
              name: '../escape',
              completedTasks: 0,
              totalTasks: 0,
              status: 'no-tasks',
              archived: true,
            },
          ]),
        }
      }
      return undefined
    })
    await expect(readWorkspaceChange(cwd, '../escape', true)).rejects.toThrow(OUTSIDE_ROOT_MESSAGE)
  })

  it('returns no task files when the archived change has none', async () => {
    const cwd = workspace()
    writeChange(cwd, '2026-10-27-no-tasks', { proposal: '# Why\n\nNothing.\n' }, true)
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            {
              name: '2026-10-27-no-tasks',
              completedTasks: 0,
              totalTasks: 0,
              status: 'no-tasks',
              archived: true,
            },
          ]),
        }
      }
      return undefined
    })
    const change = await readWorkspaceChange(cwd, '2026-10-27-no-tasks', true)
    expect(change.taskFiles).toEqual([])
  })
})

describe('openspec capability reads', () => {
  it('lists capability rows with purpose, modification and provenance', async () => {
    const cwd = workspace()
    writeSpec(cwd, 'alpha', '# Alpha\n\n## Purpose\n\nShows the admin state.\n')
    writeSpec(cwd, 'beta', '# Beta\n\nNo purpose section.\n')
    const producer = writeChange(
      cwd,
      '2026-10-27-add-alpha',
      { specs: { alpha: '## ADDED Requirements\n\n### Requirement: A\n\nText.\n' } },
      true,
    )
    setModified(join(producer, 'specs', 'alpha', 'spec.md'), AT_12)
    serveGit(
      gitOutput([
        {
          short: 'abc1234',
          paths: [
            'openspec/specs/alpha/spec.md',
            'openspec/changes/archive/2026-10-27-add-alpha/specs/alpha/spec.md',
          ],
        },
      ]),
    )
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--specs') {
        return {
          stdout: specsOutput(cwd, [
            { id: 'alpha', requirementCount: 4 },
            { id: 'beta', requirementCount: 1 },
          ]),
        }
      }
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            {
              name: '2026-10-27-add-alpha',
              completedTasks: 5,
              totalTasks: 5,
              status: 'complete',
              archived: true,
            },
          ]),
        }
      }
      if (command[0] === 'show') {
        return { stdout: specShowOutput(cwd, command[1] ?? '', 'The CLI overview.', []) }
      }
      return undefined
    })
    const rows = await listWorkspaceCapabilityRows(cwd)
    const alpha = rows.find((row) => row.id === 'alpha')
    expect(alpha).toMatchObject({
      id: 'alpha',
      requirementCount: 4,
      purpose: 'Shows the admin state.',
      lastChange: {
        name: '2026-10-27-add-alpha',
        date: '2026-10-27',
        completedTasks: 5,
        totalTasks: 5,
        commit: { short: 'abc1234' },
      },
      commit: { short: 'abc1234' },
    })
    const beta = rows.find((row) => row.id === 'beta')
    expect(beta).toMatchObject({ purpose: 'The CLI overview.', lastChange: null })
  })

  it('reads a capability with structured requirements, its file purpose and newest-first history', async () => {
    const cwd = workspace()
    writeSpec(cwd, 'alpha', '# Alpha\n\n## Purpose\n\nThe file purpose.\n')
    writeChange(cwd, '2026-10-01-add-alpha', { specs: { alpha: '## ADDED Requirements\n' } }, true)
    writeChange(
      cwd,
      '2026-10-20-update-alpha',
      { specs: { alpha: '## MODIFIED Requirements\n' } },
      true,
    )
    writeChange(
      cwd,
      '2026-11-01-refine-alpha',
      { specs: { alpha: '## MODIFIED Requirements\n' } },
      true,
    )
    const longText = `The system SHALL ${'x'.repeat(600)}`
    serveGit(
      gitOutput([
        {
          short: 'fff1111',
          paths: ['openspec/specs/alpha/spec.md'],
        },
        {
          short: 'bbb2222',
          paths: ['openspec/changes/archive/2026-11-01-refine-alpha/specs/alpha/spec.md'],
        },
        {
          short: 'aaa3333',
          paths: ['openspec/changes/archive/2026-10-20-update-alpha/specs/alpha/spec.md'],
        },
        {
          short: 'ccc4444',
          paths: ['openspec/changes/archive/2026-10-01-add-alpha/specs/alpha/spec.md'],
        },
      ]),
    )
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, [{ id: 'alpha', requirementCount: 2 }]) }
      }
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            {
              name: '2026-10-01-add-alpha',
              completedTasks: 6,
              totalTasks: 6,
              status: 'complete',
              archived: true,
            },
            {
              name: '2026-10-20-update-alpha',
              completedTasks: 3,
              totalTasks: 4,
              status: 'complete',
              archived: true,
            },
            {
              name: '2026-11-01-refine-alpha',
              completedTasks: 2,
              totalTasks: 2,
              status: 'complete',
              archived: true,
            },
          ]),
        }
      }
      if (command[0] === 'show') {
        expect(command).toEqual(['show', 'alpha', '--json', '--type', 'spec'])
        return {
          stdout: specShowOutput(cwd, 'alpha', 'The CLI overview.', [
            requirement({ name: 'Long', text: longText }),
            requirement({ name: 'Short', text: 'The system MUST work.' }),
          ]),
        }
      }
      return undefined
    })
    const capability = await readWorkspaceCapability(cwd, 'alpha')
    expect(capability).toMatchObject({
      id: 'alpha',
      requirementCount: 2,
      purpose: 'The file purpose.',
      lastChange: { name: '2026-11-01-refine-alpha' },
    })
    expect(capability.requirements.map((req) => req.name)).toEqual(['Long', 'Short'])
    expect(capability.requirements[0]?.text).toHaveLength(617)
    expect(capability.history.map((entry) => entry.name)).toEqual([
      '2026-11-01-refine-alpha',
      '2026-10-20-update-alpha',
      '2026-10-01-add-alpha',
    ])
    expect(capability.history.map((entry) => entry.commit?.short)).toEqual([
      'bbb2222',
      'aaa3333',
      'ccc4444',
    ])
    expect(capability.commit).toEqual(expect.objectContaining({ short: 'fff1111' }))
    // One bounded log read, then the origin read that turns each hash into a link.
    expect(execFileMock).toHaveBeenCalledTimes(2)
    const args = execFileMock.mock.calls[0]?.[1] as string[]
    expect(args).toEqual(
      expect.arrayContaining([
        'openspec/specs/alpha/spec.md',
        'openspec/changes/archive/2026-11-01-refine-alpha',
        'openspec/changes/archive/2026-10-20-update-alpha',
        'openspec/changes/archive/2026-10-01-add-alpha',
      ]),
    )
    expect(execFileMock.mock.calls[1]?.[1]).toEqual(['remote', 'get-url', 'origin'])
  })

  it('falls back to the CLI overview when the spec has no Purpose section', async () => {
    const cwd = workspace()
    writeSpec(cwd, 'alpha', '# Alpha\n\nNo purpose here.\n')
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, [{ id: 'alpha', requirementCount: 0 }]) }
      }
      if (command[0] === 'list') return { stdout: listOutput(cwd, []) }
      if (command[0] === 'show') {
        return { stdout: specShowOutput(cwd, 'alpha', 'The CLI overview.', []) }
      }
      return undefined
    })
    const capability = await readWorkspaceCapability(cwd, 'alpha')
    expect(capability.purpose).toBe('The CLI overview.')
  })

  it('reports no history for a synced-only capability', async () => {
    const cwd = workspace()
    writeSpec(cwd, 'alpha', '# Alpha\n\n## Purpose\n\nOnly synced.\n')
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, [{ id: 'alpha', requirementCount: 1 }]) }
      }
      if (command[0] === 'list') return { stdout: listOutput(cwd, []) }
      if (command[0] === 'show') {
        return { stdout: specShowOutput(cwd, 'alpha', 'Overview.', []) }
      }
      return undefined
    })
    const capability = await readWorkspaceCapability(cwd, 'alpha')
    expect(capability.history).toEqual([])
    expect(capability.lastChange).toBeNull()
  })

  it('refuses an id the CLI does not report without reading its spec', async () => {
    const cwd = workspace()
    mkdirSync(join(cwd, 'openspec', 'specs', 'wanted', 'spec.md'), { recursive: true })
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, [{ id: 'other', requirementCount: 1 }]) }
      }
      return undefined
    })
    await expect(readWorkspaceCapability(cwd, 'wanted')).rejects.toThrow(
      unreportedCapabilityMessage('wanted'),
    )
  })

  it('passes the explicit --type spec so a name shared with a change is unambiguous', async () => {
    const cwd = workspace()
    writeSpec(cwd, 'same', '# Same\n\n## Purpose\n\nShared name.\n')
    writeChange(cwd, 'same', { tasks: '- [ ] one\n' })
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, [{ id: 'same', requirementCount: 0 }]) }
      }
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            { name: 'same', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
          ]),
        }
      }
      if (command[0] === 'show') {
        return { stdout: specShowOutput(cwd, 'same', 'Overview.', []) }
      }
      return undefined
    })
    await readWorkspaceCapability(cwd, 'same')
    const showCall = spawnMock.mock.calls.find((call) => commandOf(call[1]).at(0) === 'show')
    expect(showCall).toBeDefined()
    expect(commandOf(showCall?.[1] as string[])).toEqual([
      'show',
      'same',
      '--json',
      '--type',
      'spec',
    ])
  })

  it('uses the accepted spec file commit, not a newer neighbouring file', async () => {
    const cwd = workspace()
    writeSpec(cwd, 'alpha', '# Alpha\n\n## Purpose\n\nProvenance.\n')
    serveGit(
      gitOutput([
        { short: 'aaa1111', paths: ['openspec/specs/alpha/README.md'] },
        { short: 'bbb2222', paths: ['openspec/specs/alpha/spec.md'] },
      ]),
    )
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, [{ id: 'alpha', requirementCount: 0 }]) }
      }
      if (command[0] === 'list') return { stdout: listOutput(cwd, []) }
      return undefined
    })
    const rows = await listWorkspaceCapabilityRows(cwd)
    expect(rows[0]?.commit).toMatchObject({ short: 'bbb2222' })
  })

  it('finds provenance for a nested capability id', async () => {
    const cwd = workspace()
    writeSpec(cwd, 'auth/login', '# Login\n\n## Purpose\n\nNested capability.\n')
    writeChange(
      cwd,
      '2026-11-01-add-login',
      { specs: { 'auth/login': '## ADDED Requirements\n\n### Requirement: Login\n\nText.\n' } },
      true,
    )
    serveGit(
      gitOutput([
        {
          short: 'abc1234',
          paths: ['openspec/changes/archive/2026-11-01-add-login/specs/auth/login/spec.md'],
        },
      ]),
    )
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, [{ id: 'auth/login', requirementCount: 1 }]) }
      }
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            {
              name: '2026-11-01-add-login',
              completedTasks: 3,
              totalTasks: 3,
              status: 'complete',
              archived: true,
            },
          ]),
        }
      }
      if (command[0] === 'show') {
        return { stdout: specShowOutput(cwd, 'auth/login', 'Overview.', []) }
      }
      return undefined
    })
    const capability = await readWorkspaceCapability(cwd, 'auth/login')
    expect(capability.history.map((entry) => entry.name)).toEqual(['2026-11-01-add-login'])
    expect(capability.lastChange?.name).toBe('2026-11-01-add-login')
    const rows = await listWorkspaceCapabilityRows(cwd)
    expect(rows.find((row) => row.id === 'auth/login')?.lastChange?.name).toBe(
      '2026-11-01-add-login',
    )
  })

  it('refuses a CLI-reported id a Windows shell could re-parse', async () => {
    const cwd = workspace()
    const payloads = ['alpha&echo.PWNED&rem', '%CMDCMDLINE%&echo.PWNED&rem']
    for (const evil of payloads) {
      autoCli((args) => {
        const command = commandOf(args)
        if (command[0] === 'list' && command[1] === '--specs') {
          return { stdout: specsOutput(cwd, [{ id: evil, requirementCount: 0 }]) }
        }
        if (command[0] === 'list') return { stdout: listOutput(cwd, []) }
        if (command[0] === 'show') {
          return { stdout: specShowOutput(cwd, evil, 'Overview.', []) }
        }
        return undefined
      })
      await expect(readWorkspaceCapability(cwd, evil)).rejects.toThrow(
        'cannot be passed to the CLI safely',
      )
      expect(
        spawnMock.mock.calls.some(
          (call) => commandOf(call[1]).at(0) === 'show' && commandOf(call[1]).at(1) === evil,
        ),
      ).toBe(false)
    }
  })

  it('falls back to the CLI overview when the inventory purpose section is unreadable', async () => {
    const cwd = workspace()
    writeSpec(cwd, 'alpha', '# Alpha\n\n### Purpose\n\nOnly the CLI sees this.\n')
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, [{ id: 'alpha', requirementCount: 2 }]) }
      }
      if (command[0] === 'list') return { stdout: listOutput(cwd, []) }
      if (command[0] === 'show') {
        expect(command).toEqual(['show', 'alpha', '--json', '--type', 'spec'])
        return { stdout: specShowOutput(cwd, 'alpha', 'The CLI overview.', []) }
      }
      return undefined
    })
    const rows = await listWorkspaceCapabilityRows(cwd)
    expect(rows[0]).toMatchObject({ id: 'alpha', purpose: 'The CLI overview.' })
  })

  it('refuses a capability spec that links outside the OpenSpec root', async () => {
    const cwd = workspace()
    const outside = temporaryDirectory('openspec-outside-')
    writeFileSync(join(outside, 'spec.md'), '# Outside\n')
    mkdirSync(join(cwd, 'openspec', 'specs'), { recursive: true })
    directoryLink(outside, join(cwd, 'openspec', 'specs', 'alpha'))
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, [{ id: 'alpha', requirementCount: 1 }]) }
      }
      return undefined
    })
    await expect(readWorkspaceCapability(cwd, 'alpha')).rejects.toThrow(OUTSIDE_ROOT_MESSAGE)
  })

  it('refuses a workspace without a local root before running the CLI', async () => {
    await expect(listWorkspaceCapabilities(workspace(false))).rejects.toThrow(NO_LOCAL_ROOT_MESSAGE)
    await expect(readWorkspaceCapability(workspace(false), 'alpha')).rejects.toThrow(
      NO_LOCAL_ROOT_MESSAGE,
    )
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('refuses malformed inventory output', async () => {
    const cwd = workspace()
    const malformed: unknown[] = [
      'not-an-array',
      [{ id: 'x' }],
      [{ id: '', requirementCount: 1 }],
      [{ id: 'x', requirementCount: -1 }],
      [{ id: 'x', requirementCount: 1.5 }],
    ]
    for (const specs of malformed) {
      autoCli(() => ({
        stdout: specsOutput(cwd, specs as { id: string; requirementCount: number }[]),
      }))
      await expect(listWorkspaceCapabilities(cwd)).rejects.toThrow(CAPABILITIES_MALFORMED_MESSAGE)
    }
  })

  it('reports a reported capability whose spec file cannot be read', async () => {
    const cwd = workspace()
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, [{ id: 'ghost', requirementCount: 1 }]) }
      }
      return undefined
    })
    const error = await readWorkspaceCapability(cwd, 'ghost').catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(Error)
    const message = (error as Error).message
    expect(message).toContain('Could not read the OpenSpec capability spec')
    expect(message).toContain(join(cwd, 'openspec', 'specs', 'ghost', 'spec.md'))
  })

  it('rejects malformed structured requirement output', async () => {
    const cwd = workspace()
    writeSpec(cwd, 'alpha', '# Alpha\n\n## Purpose\n\nP.\n')
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, [{ id: 'alpha', requirementCount: 1 }]) }
      }
      if (command[0] === 'list') return { stdout: listOutput(cwd, []) }
      if (command[0] === 'show') {
        return { stdout: specShowOutput(cwd, 'alpha', 'Overview.', [{ name: 'x' }]) }
      }
      return undefined
    })
    await expect(readWorkspaceCapability(cwd, 'alpha')).rejects.toThrow(
      REQUIREMENTS_MALFORMED_MESSAGE,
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
  readonly routes: Map<string, FetchRoute>
  request(path: string, query: string): Promise<Response>
  readonly removedServiceReads: string[]
}

/** A desktop shell host has `connection.fetch` but no `webServer` service. */
function routeHarness(
  workspaces: ReadonlyMap<string, string>,
  reviewGate?: ReviewGate,
): RouteHarness {
  const routes = new Map<string, FetchRoute>()
  const removedServiceReads: string[] = []
  const services: Record<string, unknown> = {
    connection: {
      fetch: {
        register(route: FetchRoute) {
          routes.set(route.path, route)
          return () => {
            routes.delete(route.path)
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
    webServer: {
      register() {
        throw new Error('the OpenSpec read routes must not depend on webServer')
      },
    },
  }
  const ctx = {
    get(name: string) {
      if (
        name === ['workflows', 'ReviewStatus'].join('') ||
        name === ['workflows', 'ArchiveGate'].join('')
      ) {
        removedServiceReads.push(name)
      }
      return services[name]
    },
    effect(callback: () => () => void) {
      return callback()
    },
  }
  registerChangeRoute(ctx as never, testRuntime(), reviewGate)
  return {
    routes,
    removedServiceReads,
    request(path, query) {
      const route = routes.get(path)
      if (route === undefined) throw new Error(`route ${path} not registered`)
      return withoutRuntimeMetadata(
        route.fetch(new Request(`http://localhost${path}${query}`, { method: 'GET' })),
      )
    },
  }
}

/** The CLI answers every detail read needs, keyed by command. */
function serveDetail(
  cwd: string,
  options: {
    readonly rows: readonly CliRow[]
    readonly deltas?: readonly unknown[]
    readonly taskPaths?: readonly string[]
    readonly capabilities?: readonly { id: string; requirementCount: number }[]
    readonly spec?: { overview: string; requirements: readonly unknown[] }
  },
): void {
  autoCli((args) => {
    const command = commandOf(args)
    if (command[0] === 'list' && command[1] === '--all') {
      return { stdout: listOutput(cwd, options.rows) }
    }
    if (command[0] === 'list' && command[1] === '--json') {
      return {
        stdout: listOutput(
          cwd,
          options.rows.filter((row) => row.archived !== true),
        ),
      }
    }
    if (command[0] === 'list' && command[1] === '--specs') {
      return { stdout: specsOutput(cwd, options.capabilities ?? []) }
    }
    if (command[0] === 'show') {
      const type = command[command.indexOf('--type') + 1]
      if (type === 'change') return { stdout: changeShowOutput(cwd, options.deltas ?? []) }
      if (type === 'spec') {
        return {
          stdout: specShowOutput(
            cwd,
            command[1] ?? '',
            options.spec?.overview ?? '',
            options.spec?.requirements ?? [],
          ),
        }
      }
    }
    if (command[0] === 'status') {
      return { stdout: statusOutput(cwd, command[2] ?? '', options.taskPaths ?? []) }
    }
    return undefined
  })
}

/** Every spawned CLI command, in spawn order. */
function spawnedCommands(): string[][] {
  return spawnMock.mock.calls.map((call) => commandOf(call[1] as readonly string[]))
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

describe('openspec read routes', () => {
  it('registers the three exact read routes on the desktop shell carrier', () => {
    const harness = routeHarness(new Map())
    expect([...harness.routes.keys()]).toEqual([CHANGES_ROUTE, CHANGE_DETAIL_ROUTE, SPECS_ROUTE])
    for (const route of harness.routes.values()) {
      expect(route).toMatchObject({
        methods: route.path === CHANGES_ROUTE ? ['GET', 'POST'] : ['GET'],
        requestBody: 'buffered',
      })
    }
  })

  it('serves the extended change list with archived rows and all three counts', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [
        { name: 'add-auth', completedTasks: 1, totalTasks: 2, status: 'in-progress' },
        {
          name: '2026-10-27-old',
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete',
          archived: true,
        },
      ],
      capabilities: [{ id: 'alpha', requirementCount: 4 }],
    })
    const response = await harness.request(CHANGES_ROUTE, '?session=s1')
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      changes: Array<{ name: string; presence: unknown; phase: string }>
      archived: Array<{ name: string }>
      counts: unknown
    }
    expect(body.changes).toHaveLength(1)
    expect(body.changes[0]).toMatchObject({
      name: 'add-auth',
      phase: 'planning',
      presence: { proposal: true, design: false, tasks: false, specs: 0 },
    })
    expect(body.archived.map((row) => row.name)).toEqual(['2026-10-27-old'])
    expect(body.counts).toEqual({ active: 1, archived: 1, capabilities: 1 })
    expect(harness.removedServiceReads).toEqual([])
  })

  it('serves one active change with its deltas and task files', async () => {
    const cwd = workspace()
    const ambient = temporaryDirectory('openspec-ambient-')
    writeFileSync(join(ambient, 'openspec.cmd'), '@exit /b 9\r\n')
    vi.stubEnv('PATH', ambient)
    const directory = writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nActive.\n',
      tasks: '- [ ] one\n',
      specs: { alpha: '# Delta\n' },
    })
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [{ name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' }],
      deltas: [
        {
          spec: 'alpha',
          operation: 'ADDED',
          requirements: [requirement({ name: 'A', text: 'The system SHALL work.' })],
        },
      ],
      taskPaths: [join(directory, 'tasks.md')],
    })
    const response = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth')
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      change: { deltas: unknown[]; taskFiles: unknown[]; archived: boolean }
    }
    expect(body.change.deltas).toEqual([
      {
        capability: 'alpha',
        operation: 'ADDED',
        requirements: [{ name: 'A', text: 'The system SHALL work.', scenarios: [] }],
      },
    ])
    expect(body.change.taskFiles).toHaveLength(1)
    expect(body.change.archived).toBe(false)
    expect(harness.removedServiceReads).toEqual([])
    expect(spawnMock.mock.calls.length).toBeGreaterThan(0)
    for (const call of spawnMock.mock.calls) {
      expect(call[0]).toBe(process.execPath)
      expect((call[1] as string[])[0]).not.toBe('/d')
    }
  })

  it('serves an archived change and hides it from the active family', async () => {
    const cwd = workspace()
    writeChange(
      cwd,
      '2026-10-27-old',
      {
        proposal: '# Why\n\nOld.\n',
        specs: { alpha: '## ADDED Requirements\n\n### Requirement: Old\n\nOld text.\n' },
      },
      true,
    )
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [
        {
          name: '2026-10-27-old',
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete',
          archived: true,
        },
      ],
    })
    const archived = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&archived=1&name=2026-10-27-old',
    )
    expect(archived.status).toBe(200)
    const archivedBody = (await archived.json()) as {
      change: { archived: boolean; archivedAt: string }
    }
    expect(archivedBody.change).toMatchObject({ archived: true, archivedAt: '2026-10-27' })

    const active = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=2026-10-27-old')
    expect(active.status).toBe(400)
    await expect(active.json()).resolves.toEqual({
      error: unreportedChangeMessage('2026-10-27-old'),
      code: 'absent',
    })

    const missingArchived = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&archived=1&name=add-auth',
    )
    expect(missingArchived.status).toBe(400)
    await expect(missingArchived.json()).resolves.toEqual({
      error: unreportedArchivedChangeMessage('add-auth'),
      code: 'absent',
    })
  })

  it('resolves a same-named active and archived change to different content', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive content.\n' })
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nArchived content.\n' }, true)
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [
        { name: 'add-auth', completedTasks: 0, totalTasks: 0, status: 'no-tasks' },
        { name: 'add-auth', completedTasks: 2, totalTasks: 2, status: 'complete', archived: true },
      ],
    })
    const active = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth')
    expect(active.status).toBe(200)
    const activeBody = (await active.json()) as { change: { archived: boolean; summary: string } }
    expect(activeBody.change).toMatchObject({ archived: false, summary: 'Active content.' })

    const archived = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&archived=1&name=add-auth',
    )
    expect(archived.status).toBe(200)
    const archivedBody = (await archived.json()) as {
      change: { archived: boolean; summary: string }
    }
    expect(archivedBody.change).toMatchObject({ archived: true, summary: 'Archived content.' })

    // A warm read keeps the family in the key: the archived body never answers
    // the active view and vice versa.
    const activeWarm = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth')
    expect(activeWarm.status).toBe(200)
    expect(await activeWarm.json()).toEqual(activeBody)
    const archivedWarm = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&archived=1&name=add-auth',
    )
    expect(archivedWarm.status).toBe(200)
    expect(await archivedWarm.json()).toEqual(archivedBody)
  })

  it('answers a warm read from the shared workspace and a forced fresh read from the readers', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [{ name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' }],
    })
    const first = await harness.request(CHANGES_ROUTE, '?session=s1')
    expect(first.status).toBe(200)
    const firstBody = (await first.json()) as {
      workspace: string
      version: number
      changes: unknown[]
    }
    expect(firstBody.workspace).toBe(workspaceIdentity(canonicalWorkspace(cwd)))
    expect(firstBody.version).toBe(0)
    expect(spawnedCommands()).toEqual([
      ['list', '--all', '--json'],
      ['list', '--specs', '--json'],
    ])

    const warm = await harness.request(CHANGES_ROUTE, '?session=s1')
    expect(warm.status).toBe(200)
    expect(await warm.json()).toEqual(firstBody)
    // The stored value answered again without running a reader.
    expect(spawnedCommands()).toHaveLength(2)

    const forced = await harness.request(CHANGES_ROUTE, '?session=s1&fresh=1')
    expect(forced.status).toBe(200)
    const forcedBody = (await forced.json()) as typeof firstBody
    // A forced check invalidates retained derived reads and advances the version.
    expect(forcedBody.version).toBe(1)
    expect({ ...forcedBody, version: firstBody.version }).toEqual(firstBody)
    expect(spawnedCommands()).toHaveLength(4)
  })

  it('shares one successful workspace read between two sessions of the same workspace', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    const harness = routeHarness(
      new Map([
        ['s1', cwd],
        ['s2', cwd],
      ]),
    )
    serveDetail(cwd, {
      rows: [{ name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' }],
    })

    const first = await harness.request(CHANGES_ROUTE, '?session=s1')
    expect(first.status).toBe(200)
    const firstBody = await first.json()
    expect(spawnedCommands()).toHaveLength(2)

    const shared = await harness.request(CHANGES_ROUTE, '?session=s2')
    expect(shared.status).toBe(200)
    expect(await shared.json()).toEqual(firstBody)
    // The second session joins the same workspace version instead of rerunning the CLI.
    expect(spawnedCommands()).toHaveLength(2)
  })

  it('does not share reads between different workspaces', async () => {
    const first = workspace()
    const second = workspace()
    const harness = routeHarness(
      new Map([
        ['s1', first],
        ['s2', second],
      ]),
    )
    const one = spawnQueue()
    const firstPending = harness.request(CHANGES_ROUTE, '?session=s1')
    expect(one).toHaveLength(2)
    expect(one[0]).toBeDefined()
    expect(one[1]).toBeDefined()
    complete(one[0] as FakeChild, 0, listOutput(first, []))
    complete(one[1] as FakeChild, 0, specsOutput(first, []))
    expect((await firstPending).status).toBe(200)

    const two = spawnQueue()
    const secondPending = harness.request(CHANGES_ROUTE, '?session=s2')
    expect(two).toHaveLength(2)
    complete(two[0] as FakeChild, 0, listOutput(second, []))
    complete(two[1] as FakeChild, 0, specsOutput(second, []))
    expect((await secondPending).status).toBe(200)
    expect(spawnMock.mock.calls.map((call) => call[2])).toMatchObject([
      { cwd: canonicalWorkspace(first) },
      { cwd: canonicalWorkspace(first) },
      { cwd: canonicalWorkspace(second) },
      { cwd: canonicalWorkspace(second) },
    ])
  })

  it('treats aliases of one directory as the same confirmed workspace', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    const alias = join(temporaryDirectory('openspec-alias-'), 'ws')
    directoryLink(cwd, alias)
    const harness = routeHarness(
      new Map([
        ['s1', cwd],
        ['s2', alias],
      ]),
    )
    serveDetail(cwd, { rows: [] })

    const first = await harness.request(CHANGES_ROUTE, '?session=s1')
    expect(first.status).toBe(200)
    await first.json()
    const aliasRead = await harness.request(CHANGES_ROUTE, '?session=s2')
    expect(aliasRead.status).toBe(200)
    // The junction-resolved workspace is one identity, so no second CLI run.
    expect(spawnedCommands()).toHaveLength(2)
  })

  it('never answers a lost session or an unconfirmed root from shared data', async () => {
    const cwd = workspace()
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, { rows: [] })
    expect((await harness.request(CHANGES_ROUTE, '?session=s1')).status).toBe(200)
    expect(spawnedCommands()).toHaveLength(2)

    const lost = await harness.request(CHANGES_ROUTE, '?session=s2')
    expect(lost.status).toBe(400)
    await expect(lost.json()).resolves.toEqual({
      error: 'The session is not live in this host.',
      code: 'session',
    })
    expect(spawnedCommands()).toHaveLength(2)

    const missingRoot = workspace(false)
    const rootless = routeHarness(new Map([['s1', missingRoot]]))
    const refused = await rootless.request(CHANGES_ROUTE, '?session=s1')
    expect(refused.status).toBe(500)
    await expect(refused.json()).resolves.toEqual({ error: NO_LOCAL_ROOT_MESSAGE, code: 'root' })
    expect(spawnedCommands()).toHaveLength(2)
  })

  it('reuses one CLI membership read when a detail opens on the warm list', async () => {
    const cwd = workspace()
    const directory = writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nActive.\n',
      tasks: '- [ ] one\n',
      specs: { alpha: '# Delta\n' },
    })
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [{ name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' }],
      deltas: [{ spec: 'alpha', operation: 'ADDED' }],
      taskPaths: [join(directory, 'tasks.md')],
    })

    expect((await harness.request(CHANGES_ROUTE, '?session=s1&active=1')).status).toBe(200)
    expect(spawnedCommands()).toEqual([['list', '--json']])

    const detail = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth')
    expect(detail.status).toBe(200)
    expect((await detail.json()) as { change: { archived: boolean } }).toMatchObject({
      change: { archived: false },
    })
    // The detail shares the list's membership read; only its own named reads run.
    expect(
      spawnedCommands().filter((command) => command[0] === 'list' && command[1] === '--json'),
    ).toHaveLength(1)
    expect(spawnedCommands()).toEqual([
      ['list', '--json'],
      ['status', '--change', 'add-auth', '--json'],
      ['show', 'add-auth', '--json', '--type', 'change'],
    ])

    // A warm detail is served from the shared read without another CLI call.
    const warm = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth')
    expect(warm.status).toBe(200)
    expect(spawnedCommands()).toHaveLength(3)
  })

  it('coalesces simultaneous list and detail readers into one membership read', async () => {
    const cwd = workspace()
    const directory = writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nActive.\n',
      tasks: '- [ ] one\n',
    })
    const harness = routeHarness(new Map([['s1', cwd]]))
    const children = spawnQueue()
    const listPending = harness.request(CHANGES_ROUTE, '?session=s1&active=1')
    const detailPending = harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth')
    // One active membership read is shared; the detail's named reads wait for it.
    expect(children).toHaveLength(1)
    complete(
      children[0] as FakeChild,
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
      ]),
    )
    await vi.waitFor(() => {
      expect(children).toHaveLength(3)
    })
    // The detail's own named reads start after the shared membership settles.
    complete(
      children[1] as FakeChild,
      0,
      statusOutput(cwd, 'add-auth', [join(directory, 'tasks.md')]),
    )
    complete(children[2] as FakeChild, 0, changeShowOutput(cwd, []))

    const [listResponse, detailResponse] = await Promise.all([listPending, detailPending])
    expect(listResponse.status).toBe(200)
    expect(detailResponse.status).toBe(200)
    expect(
      spawnedCommands().filter((command) => command[0] === 'list' && command[1] === '--json'),
    ).toHaveLength(1)
  })

  it('refuses a detail whose shared membership expired with the write it missed', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    const harness = routeHarness(new Map([['s1', cwd]]))
    const rows: CliRow[] = [
      { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
    ]
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--json') {
        return { stdout: listOutput(cwd, rows) }
      }
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, []) }
      }
      return { stdout: '', code: 1, stderr: 'unexpected call' }
    })

    const first = await harness.request(CHANGES_ROUTE, '?session=s1&active=1')
    const firstBody = (await first.json()) as { version: number }
    rows.length = 0
    const detail = await harness.request(
      CHANGE_DETAIL_ROUTE,
      `?session=s1&name=add-auth&fresh=1&version=${String(firstBody.version)}`,
    )
    expect(detail.status).toBe(400)
    await expect(detail.json()).resolves.toEqual({
      error: unreportedChangeMessage('add-auth'),
      code: 'absent',
    })
    expect(spawnedCommands().filter((command) => command[1] === '--json')).toHaveLength(2)
  })

  it('refuses a detail directory that links outside the OpenSpec root', async () => {
    const cwd = workspace()
    const outside = temporaryDirectory('openspec-outside-')
    writeFileSync(join(outside, 'proposal.md'), '# Outside\n')
    mkdirSync(join(cwd, 'openspec', 'changes'), { recursive: true })
    directoryLink(outside, join(cwd, 'openspec', 'changes', 'add-auth'))
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [{ name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' }],
    })
    const detail = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth')
    expect(detail.status).toBe(500)
    await expect(detail.json()).resolves.toEqual({ error: OUTSIDE_ROOT_MESSAGE })
  })

  it('never hands a pre-write read to a caller and keeps the new version current', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    const reads = new WorkspaceReads()
    const children = spawnQueue()
    const rowsOf = (name: string, completedTasks: number) => ({
      changes: [
        {
          name,
          completedTasks,
          totalTasks: 1,
          status: 'in-progress' as const,
          modified: '2026-11-05T00:00:00.000Z',
          archived: false,
        },
      ],
      archived: [],
    })

    // The oldest read starts before the first write and stays open.
    const oldest = reads.read(cwd, 'rows', () => readWorkspaceChangeRows(cwd))
    expect(reads.versionOf(cwd)).toBe(0)
    expect(reads.invalidate(cwd)).toBe(1)
    const second = reads.read(cwd, 'rows', () => readWorkspaceChangeRows(cwd))
    // Two sessions join the same current-version read instead of starting a third.
    const joined = reads.read(cwd, 'rows', () => readWorkspaceChangeRows(cwd))
    expect(reads.invalidate(cwd)).toBe(2)
    const newest = reads.read(cwd, 'rows', () => readWorkspaceChangeRows(cwd))
    expect(children).toHaveLength(3)

    const newestRows = rowsOf('newest', 1)
    const secondRows = rowsOf('second', 0)
    const oldestRows = rowsOf('oldest', 0)
    complete(children[2] as FakeChild, 0, listOutput(cwd, [...newestRows.changes]))
    complete(children[1] as FakeChild, 0, listOutput(cwd, [...secondRows.changes]))
    complete(children[0] as FakeChild, 0, listOutput(cwd, [...oldestRows.changes]))

    await expect(newest).resolves.toEqual({ version: 2, value: newestRows })
    // Every completion from before the writes re-reads the current version
    // instead of handing its obsolete value to a caller or the store.
    await expect(second).resolves.toEqual({ version: 2, value: newestRows })
    await expect(joined).resolves.toEqual({ version: 2, value: newestRows })
    await expect(oldest).resolves.toEqual({ version: 2, value: newestRows })
    expect(spawnMock).toHaveBeenCalledTimes(3)
    expect(reads.retainedVersion(cwd, 'rows')).toBe(2)
    expect(reads.retained(cwd, 'rows')?.value).toEqual(newestRows)
  })

  it('does not store a failed read', async () => {
    const cwd = workspace()
    const harness = routeHarness(new Map([['s1', cwd]]))
    let failing = true
    autoCli((args) => {
      if (failing) return { stdout: '', code: 1, stderr: 'the CLI is unavailable' }
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--all') return { stdout: listOutput(cwd, []) }
      if (command[0] === 'list' && command[1] === '--specs') return { stdout: specsOutput(cwd, []) }
      return undefined
    })
    const failed = await harness.request(CHANGES_ROUTE, '?session=s1')
    expect(failed.status).toBe(500)
    await expect(failed.json()).resolves.toEqual({
      error: '`openspec list --all` failed: the CLI is unavailable',
    })

    failing = false
    const read = await harness.request(CHANGES_ROUTE, '?session=s1')
    expect(read.status).toBe(200)
    expect(spawnMock).toHaveBeenCalledTimes(4)
  })

  it('retains a current read past the old snapshot window until a write or a forced read', async () => {
    vi.useFakeTimers()
    try {
      const cwd = workspace()
      const harness = routeHarness(new Map([['s1', cwd]]))
      serveDetail(cwd, { rows: [] })
      const first = await harness.request(CHANGES_ROUTE, '?session=s1')
      expect(first.status).toBe(200)
      await first.json()
      expect(spawnMock).toHaveBeenCalledTimes(2)

      vi.advanceTimersByTime(60_000)
      const retained = await harness.request(CHANGES_ROUTE, '?session=s1')
      expect(retained.status).toBe(200)
      await retained.json()
      // The version is still current, so time alone does not rerun a reader.
      expect(spawnMock).toHaveBeenCalledTimes(2)

      const forced = await harness.request(CHANGES_ROUTE, '?session=s1&fresh=1')
      expect(forced.status).toBe(200)
      await forced.json()
      expect(spawnMock).toHaveBeenCalledTimes(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it('joins a concurrent read instead of starting a second one', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    const harness = routeHarness(new Map([['s1', cwd]]))
    const children = spawnQueue()
    const first = harness.request(CHANGES_ROUTE, '?session=s1')
    const second = harness.request(CHANGES_ROUTE, '?session=s1')
    expect(children).toHaveLength(2)
    const list = children[0]
    const specs = children[1]
    if (list === undefined || specs === undefined) throw new Error('the CLI was not spawned twice')

    complete(
      list,
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
      ]),
    )
    complete(specs, 0, specsOutput(cwd, []))
    const [firstResponse, secondResponse] = await Promise.all([first, second])
    expect(firstResponse.status).toBe(200)
    expect(secondResponse.status).toBe(200)
    expect(await firstResponse.json()).toEqual(await secondResponse.json())
  })

  it('evicts the oldest retained read past the per-workspace entry limit', async () => {
    const cwd = workspace()
    const ids = Array.from(
      { length: WORKSPACE_READ_ENTRIES_MAX + 1 },
      (_, index) => `cap-${String(index)}`,
    )
    for (const id of ids) writeSpec(cwd, id, `# ${id}\n`)
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [],
      capabilities: ids.map((id) => ({ id, requirementCount: 1 })),
      spec: { overview: 'Overview.', requirements: [] },
    })
    for (const id of ids) {
      const response = await harness.request(SPECS_ROUTE, `?session=s1&id=${id}`)
      expect(response.status).toBe(200)
      await response.json()
    }
    const reads = spawnMock.mock.calls.length

    const newest = await harness.request(SPECS_ROUTE, `?session=s1&id=${ids.at(-1) ?? ''}`)
    expect(newest.status).toBe(200)
    await newest.json()
    expect(spawnMock.mock.calls.length).toBe(reads)

    const oldest = await harness.request(SPECS_ROUTE, `?session=s1&id=${ids[0] ?? ''}`)
    expect(oldest.status).toBe(200)
    await oldest.json()
    // The evicted capability is read again; its cached inventory and membership
    // may still be current, so only the capability's own named read must rerun.
    expect(spawnMock.mock.calls.length).toBeGreaterThan(reads)
    expect(
      spawnedCommands().filter(
        (command) => command[0] === 'show' && command[1] === ids[0] && command[4] === 'spec',
      ),
    ).toHaveLength(2)
  })

  it('reuses a successful overview across an unrelated write and reruns only an edited spec', async () => {
    const cwd = workspace()
    const alphaFile = writeSpec(cwd, 'alpha', '# Alpha\n\nNo purpose here.\n')
    const betaFile = writeSpec(cwd, 'beta', '# Beta\n\nNo purpose here either.\n')
    setModified(alphaFile, AT_10)
    setModified(betaFile, AT_11)
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [],
      capabilities: [
        { id: 'alpha', requirementCount: 0 },
        { id: 'beta', requirementCount: 0 },
      ],
      spec: { overview: 'The CLI overview.', requirements: [] },
    })
    const showIds = (): string[] =>
      spawnedCommands()
        .filter((command) => command[0] === 'show')
        .map((command) => command[1] ?? '')

    const first = await harness.request(SPECS_ROUTE, '?session=s1')
    expect(first.status).toBe(200)
    expect(showIds()).toEqual(['alpha', 'beta'])

    // An unrelated active-row update advances the shared workspace version.
    const written = await harness.request(CHANGES_ROUTE, '?session=s1&active=1&fresh=1')
    expect(written.status).toBe(200)
    const afterWrite = await harness.request(SPECS_ROUTE, '?session=s1&fresh=1')
    expect(afterWrite.status).toBe(200)
    // Both overviews stay cached by their own spec version.
    expect(showIds()).toEqual(['alpha', 'beta'])

    // Only the edited spec's overview is read again.
    writeFileSync(alphaFile, '# Alpha\n\nEdited, still no purpose.\n')
    setModified(alphaFile, AT_12)
    const edited = await harness.request(SPECS_ROUTE, '?session=s1&fresh=1')
    expect(edited.status).toBe(200)
    expect(showIds()).toEqual(['alpha', 'beta', 'alpha'])
  })

  it('does not store an inventory whose overview fallback failed', async () => {
    const cwd = workspace()
    writeSpec(cwd, 'alpha', '# Alpha\n\nNo purpose here.\n')
    const harness = routeHarness(new Map([['s1', cwd]]))
    let failing = true
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, [{ id: 'alpha', requirementCount: 0 }]) }
      }
      if (command[0] === 'list') return { stdout: listOutput(cwd, []) }
      if (command[0] === 'show') {
        return failing
          ? { stdout: '', code: 1, stderr: 'the overview is unavailable' }
          : { stdout: specShowOutput(cwd, 'alpha', 'The CLI overview.', []) }
      }
      return undefined
    })

    const failed = await harness.request(SPECS_ROUTE, '?session=s1')
    expect(failed.status).toBe(500)
    expect(((await failed.json()) as { error: string }).error).toContain(
      'the overview is unavailable',
    )

    failing = false
    const retried = await harness.request(SPECS_ROUTE, '?session=s1&fresh=1')
    expect(retried.status).toBe(200)
    const body = (await retried.json()) as { capabilities: Array<{ purpose: string }> }
    expect(body.capabilities[0]?.purpose).toBe('The CLI overview.')
    // One failed fallback and one retry; no success was stored from the failure.
    expect(spawnedCommands().filter((command) => command[0] === 'show')).toHaveLength(2)
  })

  it('runs the CLI for the picker’s forced check after another session’s write', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n', tasks: '- [ ] one\n' })
    const harness = routeHarness(
      new Map([
        ['s1', cwd],
        ['s2', cwd],
      ]),
    )
    let completed = 0
    autoCli((args) => {
      const command = commandOf(args)
      const row = {
        name: 'add-auth',
        completedTasks: completed,
        totalTasks: 1,
        status: completed === 1 ? ('complete' as const) : ('in-progress' as const),
      }
      if (command[0] === 'list' && command[1] === '--json') {
        return { stdout: listOutput(cwd, [row]) }
      }
      if (command[0] === 'list' && command[1] === '--all') {
        return { stdout: listOutput(cwd, [row]) }
      }
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, []) }
      }
      return undefined
    })

    // Session one confirms version 0.
    const first = await harness.request(CHANGES_ROUTE, '?session=s1&active=1')
    expect(((await first.json()) as { version: number }).version).toBe(0)
    // Another session's write-notification read lands at version 1 with 0/1.
    const shared = await harness.request(CHANGES_ROUTE, '?session=s2&active=1&fresh=1&version=0')
    expect(((await shared.json()) as { version: number }).version).toBe(1)
    const runs = spawnedCommands().length

    // The CLI moves on without another Host write.
    completed = 1
    // The panel's join shape reuses the post-write read.
    const joined = await harness.request(CHANGES_ROUTE, '?session=s1&active=1&fresh=1&version=0')
    expect(joined.status).toBe(200)
    expect(spawnedCommands().length).toBe(runs)
    const joinedBody = (await joined.json()) as { changes: Array<{ completedTasks: number }> }
    expect(joinedBody.changes[0]?.completedTasks).toBe(0)

    // The picker's forced shape verifies the source and sees the CLI's progress.
    const forced = await harness.request(CHANGES_ROUTE, '?session=s1&active=1&fresh=1')
    expect(forced.status).toBe(200)
    expect(spawnedCommands().length).toBeGreaterThan(runs)
    const forcedBody = (await forced.json()) as { changes: Array<{ completedTasks: number }> }
    expect(forcedBody.changes[0]?.completedTasks).toBe(1)
  })

  it('verifies the source for a Retry shape after a stale version hid an error', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n', tasks: '- [ ] one\n' })
    const harness = routeHarness(
      new Map([
        ['s1', cwd],
        ['s2', cwd],
      ]),
    )
    let completed = 0
    autoCli((args) => {
      const command = commandOf(args)
      const row = {
        name: 'add-auth',
        completedTasks: completed,
        totalTasks: 1,
        status: completed === 1 ? ('complete' as const) : ('in-progress' as const),
      }
      if (command[0] === 'list' && command[1] === '--json') {
        return { stdout: listOutput(cwd, [row]) }
      }
      if (command[0] === 'list' && command[1] === '--all') {
        return { stdout: listOutput(cwd, [row]) }
      }
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, []) }
      }
      return undefined
    })

    // Session one's error state displayed version 0.
    const first = await harness.request(CHANGES_ROUTE, '?session=s1&active=1')
    expect(((await first.json()) as { version: number }).version).toBe(0)
    // Another session's post-write read landed at version 1 with 0/1.
    const shared = await harness.request(CHANGES_ROUTE, '?session=s2&active=1&fresh=1&version=0')
    expect(((await shared.json()) as { version: number }).version).toBe(1)
    // The CLI moves on without another Host write.
    completed = 1
    const runs = spawnedCommands().length

    // The Retry's forced shape carries no remembered version; the old join
    // shape (`fresh=1&version=0`) would answer the retained 0/1 with no CLI run.
    const retried = await harness.request(CHANGES_ROUTE, '?session=s1&active=1&fresh=1')
    expect(retried.status).toBe(200)
    expect(spawnedCommands().length).toBeGreaterThan(runs)
    const retriedBody = (await retried.json()) as { changes: Array<{ completedTasks: number }> }
    expect(retriedBody.changes[0]?.completedTasks).toBe(1)
  })

  it('keeps the local fallback for a standard task file when status fails', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n', tasks: '- [ ] one\n' })
    const harness = routeHarness(new Map([['s1', cwd]]))
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
          ]),
        }
      }
      if (command[0] === 'status') return { code: 1, stderr: 'status failed', stdout: '' }
      return undefined
    })
    const response = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&part=tasks',
    )
    expect(response.status).toBe(200)
    const body = (await response.json()) as { taskFiles: Array<{ path: string }> }
    expect(body.taskFiles.map((file) => file.path)).toEqual(['openspec/changes/add-auth/tasks.md'])
  })

  it('returns a failed status read instead of caching an empty task list', async () => {
    const cwd = workspace()
    const directory = writeChange(cwd, 'add-auth', { proposal: '# Why\n' })
    // The CLI counts one task, but its file has a schema-defined name the local
    // walk cannot see: a failed status read must not become a cached "no tasks".
    writeFileSync(join(directory, 'plan.md'), '- [ ] one\n')
    let statusFails = true
    const harness = routeHarness(new Map([['s1', cwd]]))
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
          ]),
        }
      }
      if (command[0] === 'status') {
        return statusFails
          ? { code: 1, stderr: 'status failed', stdout: '' }
          : { stdout: statusOutput(cwd, 'add-auth', [join(directory, 'plan.md')]) }
      }
      return undefined
    })
    const statusCalls = (): number =>
      spawnedCommands().filter((command) => command[0] === 'status').length

    const failed = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&part=tasks',
    )
    expect(failed.status).toBe(500)
    const failure = (await failed.json()) as { error: string }
    expect(failure.error).toContain('openspec status --change')
    expect(failure.error).toContain('status failed')
    expect(statusCalls()).toBe(1)

    // A later read asks the CLI again instead of reusing an empty success.
    statusFails = false
    const retried = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&part=tasks',
    )
    expect(retried.status).toBe(200)
    const body = (await retried.json()) as { taskFiles: Array<{ path: string; body: string }> }
    expect(body.taskFiles.map((file) => file.path)).toEqual(['openspec/changes/add-auth/plan.md'])
    expect(body.taskFiles[0]?.body).toBe('- [ ] one\n')
    expect(statusCalls()).toBe(2)
  })

  it('returns the change header and requested artifact before the named readers', async () => {
    const cwd = workspace()
    const directory = writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nActive.\n',
      nestedTasks: { 'plan.md': '- [ ] one\n' },
      specs: { alpha: '# Delta\n' },
    })
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [{ name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' }],
      deltas: [{ spec: 'alpha', operation: 'ADDED' }],
      taskPaths: [join(directory, 'tasks', 'plan.md')],
    })
    const children = spawnQueue()
    const fastPending = harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth&fast=1')
    expect(children).toHaveLength(1)
    complete(
      children[0] as FakeChild,
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
      ]),
    )
    const fastResponse = await fastPending
    expect(fastResponse.status).toBe(200)
    const fast = (await fastResponse.json()) as {
      change: {
        artifacts: { proposal: string | null; tasks: string | null }
        specs: Array<{ capability: string; body: string }>
        deltas?: unknown
        taskFiles?: unknown
        version?: number
      }
      pending: string[]
    }
    expect(fast.change.artifacts.proposal).toBe('# Why\n\nActive.\n')
    expect(fast.change.artifacts.tasks).toBeNull()
    expect(fast.change.specs).toEqual([
      { capability: 'alpha', body: '# Delta\n', modified: expect.any(String) },
    ])
    expect(fast.change).not.toHaveProperty('deltas')
    expect(fast.pending).toEqual(['deltas', 'tasks', 'commit'])
    // No show, status or Git read runs before the artifact is ready.
    expect(children).toHaveLength(1)
    expect(execFileMock).not.toHaveBeenCalled()

    const restPending = harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth&rest=1')
    await vi.waitFor(() => {
      expect(children).toHaveLength(3)
    })
    complete(
      children[1] as FakeChild,
      0,
      statusOutput(cwd, 'add-auth', [join(directory, 'tasks', 'plan.md')]),
    )
    complete(children[2] as FakeChild, 0, changeShowOutput(cwd, []))
    const restResponse = await restPending
    expect(restResponse.status).toBe(200)
    const rest = (await restResponse.json()) as {
      extra: {
        deltas: unknown[]
        taskFiles: Array<{ path: string; body: string }>
        commit: unknown
      }
    }
    expect(rest.extra.deltas).toEqual([])
    expect(rest.extra.taskFiles).toHaveLength(1)
    expect(rest.extra.taskFiles[0]?.path).toBe('openspec/changes/add-auth/tasks/plan.md')
    expect(rest.extra.taskFiles[0]?.body).toBe('- [ ] one\n')
    expect(rest.extra.commit).toBeNull()
  })

  it('paints the requested active artifact while an unreadable peer is deferred', async () => {
    const cwd = workspace()
    const directory = writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nThe proposal.\n',
      tasks: '- [ ] one\n',
      specs: { alpha: '# Delta\n' },
    })
    // A peer that cannot be read as a file must not delay or fail the response.
    mkdirSync(join(directory, 'design.md'))
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [{ name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' }],
      deltas: [{ spec: 'alpha', operation: 'ADDED' }],
      taskPaths: [join(directory, 'tasks.md')],
    })
    const fast = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&fast=1&artifact=proposal',
    )
    expect(fast.status).toBe(200)
    const body = (await fast.json()) as {
      change: {
        artifacts: { proposal: string | null; design: string | null; tasks: string | null }
        initial: string
        taskFilePaths: string[]
      }
      pending: string[]
      parts?: boolean
    }
    expect(body.change.artifacts).toEqual({
      proposal: '# Why\n\nThe proposal.\n',
      design: null,
      tasks: null,
    })
    expect(body.change.initial).toBe('proposal')
    expect(body.change.taskFilePaths).toEqual(['openspec/changes/add-auth/tasks.md'])
    expect(body.parts).toBe(true)
    expect(body.pending).toContain('bodies')
    // The first paint ran the membership read only.
    expect(spawnedCommands()).toEqual([['list', '--json']])
    expect(execFileMock).not.toHaveBeenCalled()

    // The deferred bodies read reports the unreadable peer with its path.
    const bodies = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&part=bodies',
    )
    expect(bodies.status).toBe(500)
    const failure = (await bodies.json()) as { error: string }
    expect(failure.error).toContain(
      `Could not read the OpenSpec artifact ${join(directory, 'design.md')}`,
    )
    expect(failure.error).toContain('EISDIR')
  })

  it('paints the requested archived artifact while an unreadable peer is deferred', async () => {
    const cwd = workspace()
    const directory = writeChange(
      cwd,
      '2026-10-27-old',
      {
        proposal: '# Why\n\nOld.\n',
        specs: { alpha: '## ADDED Requirements\n\n### Requirement: Old\n\nOld text.\n' },
        nestedTasks: { 'plan.md': '- [ ] one\n' },
      },
      true,
    )
    mkdirSync(join(directory, 'design.md'))
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [
        {
          name: '2026-10-27-old',
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete',
          archived: true,
        },
      ],
    })
    const fast = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=2026-10-27-old&archived=1&fast=1&artifact=proposal',
    )
    expect(fast.status).toBe(200)
    const body = (await fast.json()) as {
      change: {
        artifacts: { proposal: string | null; design: string | null }
        deltas?: unknown
        taskFilePaths: string[]
      }
    }
    expect(body.change.artifacts.proposal).toBe('# Why\n\nOld.\n')
    expect(body.change.artifacts.design).toBeNull()
    // The Specs artifact was not selected, so its files were not read either.
    expect(body.change).not.toHaveProperty('deltas')
    expect(body.change.taskFilePaths).toEqual([
      'openspec/changes/archive/2026-10-27-old/tasks/plan.md',
    ])

    const bodies = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=2026-10-27-old&archived=1&part=bodies',
    )
    expect(bodies.status).toBe(500)
    const failure = (await bodies.json()) as { error: string }
    expect(failure.error).toContain(
      `Could not read the OpenSpec artifact ${join(directory, 'design.md')}`,
    )
  })

  it('loads structured deltas, task paths and commit only as named parts', async () => {
    const cwd = workspace()
    const directory = writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nActive.\n',
      tasks: '- [ ] one\n',
      specs: { alpha: '# Delta\n' },
    })
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [{ name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' }],
      deltas: [
        {
          spec: 'alpha',
          operation: 'ADDED',
          requirements: [requirement({ name: 'A', text: 'The system SHALL work.' })],
        },
      ],
      taskPaths: [join(directory, 'tasks.md')],
    })
    const fast = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&fast=1&artifact=proposal',
    )
    expect(fast.status).toBe(200)
    expect(spawnedCommands()).toEqual([['list', '--json']])
    expect(execFileMock).not.toHaveBeenCalled()

    const deltas = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&part=deltas',
    )
    expect(deltas.status).toBe(200)
    const deltasBody = (await deltas.json()) as { deltas: unknown[] }
    expect(deltasBody.deltas).toEqual([
      {
        capability: 'alpha',
        operation: 'ADDED',
        requirements: [{ name: 'A', text: 'The system SHALL work.', scenarios: [] }],
      },
    ])
    expect(spawnedCommands()).toEqual([
      ['list', '--json'],
      ['show', 'add-auth', '--json', '--type', 'change'],
    ])

    const tasks = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth&part=tasks')
    expect(tasks.status).toBe(200)
    const tasksBody = (await tasks.json()) as {
      taskFiles: Array<{ path: string; body: string; modified: string }>
    }
    expect(tasksBody.taskFiles).toEqual([
      {
        path: 'openspec/changes/add-auth/tasks.md',
        body: '- [ ] one\n',
        modified: expect.any(String),
      },
    ])
    expect(spawnedCommands()).toContainEqual(['status', '--change', 'add-auth', '--json'])

    const commit = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&part=commit',
    )
    expect(commit.status).toBe(200)
    expect(execFileMock).toHaveBeenCalled()

    // Each part is stored by its own input: a warm read runs no CLI at all.
    const before = spawnMock.mock.calls.length
    expect(
      (await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth&part=deltas')).status,
    ).toBe(200)
    expect(spawnMock.mock.calls.length).toBe(before)
  })

  it('renders the selected Specs artifact from files without the structured read', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nActive.\n',
      specs: { alpha: '# Delta\n' },
    })
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [{ name: 'add-auth', completedTasks: 0, totalTasks: 0, status: 'no-tasks' }],
    })
    const fast = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&fast=1&artifact=specs',
    )
    expect(fast.status).toBe(200)
    const body = (await fast.json()) as {
      change: { specs: Array<{ capability: string; body: string }> }
    }
    expect(body.change.specs).toEqual([
      { capability: 'alpha', body: '# Delta\n', modified: expect.any(String) },
    ])
    // No `show --type change` runs for the requested artifact body.
    expect(spawnedCommands()).toEqual([['list', '--json']])
  })

  it('carries task file times and counts them in the shown modification fact', async () => {
    const cwd = workspace()
    const directory = writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nActive.\n',
      tasks: '- [ ] one\n',
      nestedTasks: { 'late.md': '- [ ] late\n' },
    })
    setModified(join(directory, 'proposal.md'), AT_10)
    setModified(join(directory, 'tasks.md'), AT_11)
    setModified(join(directory, 'tasks', 'late.md'), AT_14)
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [{ name: 'add-auth', completedTasks: 0, totalTasks: 2, status: 'in-progress' }],
      taskPaths: [join(directory, 'tasks.md'), join(directory, 'tasks', 'late.md')],
    })
    const fast = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&fast=1&artifact=proposal',
    )
    expect(fast.status).toBe(200)
    const body = (await fast.json()) as {
      change: { modified: string; taskFilePaths: string[] }
    }
    expect(body.change.modified).toBe(AT_14)
    expect(body.change.taskFilePaths).toEqual([
      'openspec/changes/add-auth/tasks.md',
      'openspec/changes/add-auth/tasks/late.md',
    ])

    const tasks = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth&part=tasks')
    expect(tasks.status).toBe(200)
    const tasksBody = (await tasks.json()) as {
      taskFiles: Array<{ path: string; modified: string }>
    }
    expect(
      tasksBody.taskFiles.map((file) => ({ path: file.path, modified: file.modified })),
    ).toEqual([
      { path: 'openspec/changes/add-auth/tasks.md', modified: AT_11 },
      { path: 'openspec/changes/add-auth/tasks/late.md', modified: AT_14 },
    ])
  })

  it('returns an archived header with parsed deltas and loads its task files later', async () => {
    const cwd = workspace()
    writeChange(
      cwd,
      '2026-10-27-old',
      {
        proposal: '# Why\n\nOld.\n',
        specs: { alpha: '## ADDED Requirements\n\n### Requirement: Old\n\nOld text.\n' },
        nestedTasks: { 'plan.md': '- [x] one\n' },
      },
      true,
    )
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [
        {
          name: '2026-10-27-old',
          completedTasks: 1,
          totalTasks: 1,
          status: 'complete',
          archived: true,
        },
      ],
    })
    const fastResponse = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=2026-10-27-old&archived=1&fast=1',
    )
    expect(fastResponse.status).toBe(200)
    const fast = (await fastResponse.json()) as {
      change: { archived: boolean; deltas: unknown[] }
      pending: string[]
    }
    expect(fast.change.archived).toBe(true)
    expect(fast.change.deltas).toEqual([
      {
        capability: 'alpha',
        operation: 'ADDED',
        requirements: [{ name: 'Old', text: 'Old text.', scenarios: [] }],
      },
    ])
    expect(fast.pending).toEqual(['tasks', 'commit'])

    const restResponse = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=2026-10-27-old&archived=1&rest=1',
    )
    expect(restResponse.status).toBe(200)
    const rest = (await restResponse.json()) as {
      extra: { taskFiles: Array<{ path: string }> }
    }
    expect(rest.extra.taskFiles.map((file) => file.path)).toEqual([
      'openspec/changes/archive/2026-10-27-old/tasks/plan.md',
    ])
  })

  it('reuses the named change readers until its version changes', async () => {
    const cwd = workspace()
    const directory = writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nActive.\n',
      tasks: '- [ ] one\n',
    })
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [{ name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' }],
      taskPaths: [join(directory, 'tasks.md')],
    })
    const fast = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth&fast=1')
    const fastBody = (await fast.json()) as { version: number }
    const firstRest = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth&rest=1')
    expect(firstRest.status).toBe(200)
    const reads = spawnMock.mock.calls.length

    const warmRest = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth&rest=1')
    expect(warmRest.status).toBe(200)
    expect(spawnMock.mock.calls.length).toBe(reads)

    const renewed = await harness.request(
      CHANGE_DETAIL_ROUTE,
      `?session=s1&name=add-auth&rest=1&fresh=1&version=${String(fastBody.version)}`,
    )
    expect(renewed.status).toBe(200)
    expect(spawnMock.mock.calls.length).toBe(reads + 3)
  })

  it('advances the version and drops retained parts on a forced no-version refresh', async () => {
    const cwd = workspace()
    const directory = writeChange(cwd, 'add-auth', {
      proposal: '# Why old\n',
      tasks: '- [ ] one\n',
      specs: { alpha: '# Delta\n' },
    })
    const specFile = writeSpec(cwd, 'alpha', '# Alpha\n\n## Purpose\n\nOld purpose.\n')
    const harness = routeHarness(new Map([['s1', cwd]]))
    let requirementList = [requirement({ name: 'Old', text: 'The system SHALL stay old.' })]
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--json') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
          ]),
        }
      }
      if (command[0] === 'list' && command[1] === '--all') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
          ]),
        }
      }
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, [{ id: 'alpha', requirementCount: 1 }]) }
      }
      if (command[0] === 'show') {
        const type = command[command.indexOf('--type') + 1]
        if (type === 'change') return { stdout: changeShowOutput(cwd, []) }
        if (type === 'spec') {
          return { stdout: specShowOutput(cwd, 'alpha', 'Overview.', requirementList) }
        }
      }
      if (command[0] === 'status') {
        return { stdout: statusOutput(cwd, 'add-auth', [join(directory, 'tasks.md')]) }
      }
      return undefined
    })

    // Warm the header, bodies, structured extra and capability caches at version 0.
    const warmFast = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&fast=1&artifact=proposal',
    )
    const warmFastBody = (await warmFast.json()) as {
      change: { artifacts: { proposal: string | null } }
      version: number
    }
    expect(warmFastBody.version).toBe(0)
    expect(warmFastBody.change.artifacts.proposal).toBe('# Why old\n')
    const warmBodies = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&part=bodies',
    )
    expect(
      ((await warmBodies.json()) as { bodies: { artifacts: { proposal: string } } }).bodies
        .artifacts.proposal,
    ).toBe('# Why old\n')
    const warmCapability = await harness.request(SPECS_ROUTE, '?session=s1&id=alpha&fast=1')
    expect(((await warmCapability.json()) as { version: number }).version).toBe(0)
    const warmRest = await harness.request(SPECS_ROUTE, '?session=s1&id=alpha&rest=1')
    const warmRestBody = (await warmRest.json()) as {
      extra: { requirements: Array<{ name: string }> }
      version: number
    }
    expect(warmRestBody.version).toBe(0)
    expect(warmRestBody.extra.requirements.map((entry) => entry.name)).toEqual(['Old'])

    // The files change without a write notification, then the user refreshes.
    writeFileSync(join(directory, 'proposal.md'), '# Why new\n')
    writeFileSync(specFile, '# Alpha\n\n## Purpose\n\nNew purpose.\n')
    requirementList = [requirement({ name: 'New', text: 'The system SHALL be new.' })]

    const refreshed = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&fast=1&artifact=proposal&fresh=1',
    )
    const refreshedBody = (await refreshed.json()) as {
      change: { artifacts: { proposal: string | null } }
      version: number
    }
    expect(refreshedBody.version).toBe(1)
    expect(refreshedBody.change.artifacts.proposal).toBe('# Why new\n')
    const bodiesAfter = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&part=bodies',
    )
    const bodiesAfterBody = (await bodiesAfter.json()) as {
      bodies: { artifacts: { proposal: string } }
      version: number
    }
    expect(bodiesAfterBody.bodies.artifacts.proposal).toBe('# Why new\n')
    expect(bodiesAfterBody.version).toBe(1)

    const capabilityAfter = await harness.request(
      SPECS_ROUTE,
      '?session=s1&id=alpha&fast=1&fresh=1',
    )
    const capabilityBody = (await capabilityAfter.json()) as {
      capability: { body: string }
      version: number
    }
    expect(capabilityBody.version).toBe(2)
    expect(capabilityBody.capability.body).toContain('New purpose.')
    const restAfter = await harness.request(SPECS_ROUTE, '?session=s1&id=alpha&rest=1')
    const restAfterBody = (await restAfter.json()) as {
      extra: { requirements: Array<{ name: string }> }
      version: number
    }
    expect(restAfterBody.version).toBe(2)
    expect(restAfterBody.extra.requirements.map((entry) => entry.name)).toEqual(['New'])
  })

  it('spawns a fresh picker list instead of joining a pre-completion read', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n', tasks: '- [ ] one\n' })
    const harness = routeHarness(new Map([['s1', cwd]]))
    let completed = 0
    const rowOutput = (): string =>
      listOutput(cwd, [
        {
          name: 'add-auth',
          completedTasks: completed,
          totalTasks: 1,
          status: completed === 1 ? 'complete' : 'in-progress',
        },
      ])
    const children = spawnQueue()

    // A background active check is held while the CLI still reports 0/1.
    const background = harness.request(CHANGES_ROUTE, '?session=s1&active=1&fresh=1')
    expect(children).toHaveLength(1)
    expect(commandOf(spawnMock.mock.calls[0]?.[1] as readonly string[])).toEqual(['list', '--json'])

    // The tasks completed; the picker's forced check must not join that old read.
    completed = 1
    const picker = harness.request(CHANGES_ROUTE, '?session=s1&active=1&fresh=1')
    expect(children).toHaveLength(2)
    complete(children[1] as FakeChild, 0, rowOutput())
    const pickerBody = (await (await picker).json()) as {
      changes: Array<{ completedTasks: number; status: string }>
      version: number
    }
    expect(pickerBody.changes[0]).toMatchObject({ completedTasks: 1, status: 'complete' })
    expect(pickerBody.version).toBe(2)

    // Releasing the old 0/1 read afterwards cannot replace the fresh state.
    complete(
      children[0] as FakeChild,
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
      ]),
    )
    const backgroundBody = (await (await background).json()) as {
      changes: Array<{ completedTasks: number; status: string }>
      version: number
    }
    expect(backgroundBody.changes[0]).toMatchObject({ completedTasks: 1, status: 'complete' })
    expect(backgroundBody.version).toBe(2)
    const cached = await harness.request(CHANGES_ROUTE, '?session=s1&active=1')
    const cachedBody = (await cached.json()) as {
      changes: Array<{ completedTasks: number }>
      version: number
    }
    expect(cachedBody.changes[0]?.completedTasks).toBe(1)
    expect(cachedBody.version).toBe(2)
    expect(spawnMock).toHaveBeenCalledTimes(2)
  })

  it('advances once per new observation token and joins the same save from another session', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nActive.\n',
      tasks: '- [ ] one\n- [ ] two\n',
    })
    const harness = routeHarness(
      new Map([
        ['s1', cwd],
        ['s2', cwd],
      ]),
    )
    const children = spawnQueue()
    const initial = harness.request(CHANGES_ROUTE, '?session=s1&active=1')
    expect(children).toHaveLength(1)
    complete(
      children[0] as FakeChild,
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 1, totalTasks: 2, status: 'in-progress' },
      ]),
    )
    expect(((await (await initial).json()) as { version: number }).version).toBe(0)

    const token1 = encodeURIComponent('openspec/changes/add-auth/tasks.md@v1')
    const token2 = encodeURIComponent('openspec/changes/add-auth/tasks.md@v2')
    // First save: a fresh read starts at version 1 and stays held.
    const save1 = harness.request(
      CHANGES_ROUTE,
      `?session=s1&active=1&fresh=1&version=0&observe=${token1}`,
    )
    expect(children).toHaveLength(2)
    // Second save arrives while the first read is still running: a new token
    // advances to version 2 and starts its own post-write read.
    const save2 = harness.request(
      CHANGES_ROUTE,
      `?session=s1&active=1&fresh=1&version=0&observe=${token2}`,
    )
    expect(children).toHaveLength(3)
    // Another session observing the same save shares that read without a CLI run.
    const joined = harness.request(
      CHANGES_ROUTE,
      `?session=s2&active=1&fresh=1&version=0&observe=${token2}`,
    )
    expect(children).toHaveLength(3)

    complete(
      children[2] as FakeChild,
      0,
      listOutput(cwd, [{ name: 'add-auth', completedTasks: 2, totalTasks: 2, status: 'complete' }]),
    )
    const save2Body = (await (await save2).json()) as {
      changes: Array<{ completedTasks: number; status: string }>
      version: number
    }
    expect(save2Body.version).toBe(2)
    expect(save2Body.changes[0]).toMatchObject({ completedTasks: 2, status: 'complete' })
    const joinedBody = (await (await joined).json()) as {
      changes: Array<{ completedTasks: number }>
      version: number
    }
    expect(joinedBody.version).toBe(2)
    expect(joinedBody.changes[0]?.completedTasks).toBe(2)

    // The old first save's 1/2 completion arrives last and cannot be published.
    complete(
      children[1] as FakeChild,
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 1, totalTasks: 2, status: 'in-progress' },
      ]),
    )
    const save1Body = (await (await save1).json()) as {
      changes: Array<{ completedTasks: number; status: string }>
      version: number
    }
    expect(save1Body.version).toBe(2)
    expect(save1Body.changes[0]).toMatchObject({ completedTasks: 2, status: 'complete' })
    const cached = harness.request(CHANGES_ROUTE, '?session=s1&active=1')
    const cachedBody = (await (await cached).json()) as {
      changes: Array<{ completedTasks: number }>
      version: number
    }
    expect(cachedBody.version).toBe(2)
    expect(cachedBody.changes[0]?.completedTasks).toBe(2)
    expect(spawnMock).toHaveBeenCalledTimes(3)
  })

  it('returns saved task text before CLI progress and shares one active list read', async () => {
    const cwd = workspace()
    const directory = writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    const planFile = join(directory, 'plan.md')
    let planBody = '- [x] one\n- [ ] two\n'
    writeFileSync(planFile, planBody)
    const harness = routeHarness(new Map([['s1', cwd]]))
    const children: FakeChild[] = []
    const held: FakeChild[] = []
    let holdList = false
    let completed = 1
    spawnMock.mockImplementation((_file: string, args: readonly string[]) => {
      const child = new FakeChild()
      children.push(child)
      const command = commandOf(args)
      queueMicrotask(() => {
        if (command[0] === 'list' && command[1] === '--json') {
          if (holdList) {
            held.push(child)
            return
          }
          complete(
            child,
            0,
            listOutput(cwd, [
              {
                name: 'add-auth',
                completedTasks: completed,
                totalTasks: 2,
                status: completed === 2 ? 'complete' : 'in-progress',
              },
            ]),
          )
          return
        }
        if (command[0] === 'list' && command[1] === '--all') {
          complete(
            child,
            0,
            listOutput(cwd, [
              {
                name: 'add-auth',
                completedTasks: completed,
                totalTasks: 2,
                status: completed === 2 ? 'complete' : 'in-progress',
              },
            ]),
          )
          return
        }
        if (command[0] === 'list' && command[1] === '--specs') {
          complete(child, 0, specsOutput(cwd, []))
          return
        }
        if (command[0] === 'show') {
          complete(child, 0, changeShowOutput(cwd, []))
          return
        }
        if (command[0] === 'status') {
          complete(child, 0, statusOutput(cwd, 'add-auth', [planFile]))
          return
        }
        complete(child, 1, '', `unexpected openspec call: ${command.join(' ')}`)
      })
      return child
    })
    const listJsonCalls = (): number =>
      spawnedCommands().filter((command) => command[0] === 'list' && command[1] === '--json').length

    // Open the Tasks view with the schema-defined task file.
    const open = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&fast=1&artifact=tasks',
    )
    expect(open.status).toBe(200)
    const openBody = (await open.json()) as {
      change: { completedTasks: number }
      version: number
    }
    expect(openBody.change.completedTasks).toBe(1)
    expect(openBody.version).toBe(0)
    const initialTasks = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&part=tasks',
    )
    const initialTasksBody = (await initialTasks.json()) as {
      taskFiles: Array<{ path: string; body: string }>
    }
    expect(initialTasksBody.taskFiles[0]?.body).toBe('- [x] one\n- [ ] two\n')
    expect(listJsonCalls()).toBe(1)

    // Save plan.md: text and progress separate, and the progress CLI read is held.
    planBody = '- [x] one\n- [x] two\n'
    writeFileSync(planFile, planBody)
    completed = 2
    holdList = true
    const token = encodeURIComponent('openspec/changes/add-auth/plan.md@v2')
    const refreshed = await harness.request(
      CHANGE_DETAIL_ROUTE,
      `?session=s1&name=add-auth&fast=1&artifact=tasks&fresh=1&version=0&observe=${token}`,
    )
    expect(refreshed.status).toBe(200)
    const refreshedBody = (await refreshed.json()) as {
      change: { completedTasks: number; artifacts: { tasks: string | null } }
      pending: string[]
      version: number
    }
    // The fast response returns without awaiting any CLI list read.
    expect(refreshedBody.version).toBe(1)
    expect(refreshedBody.change.completedTasks).toBe(1)
    expect(refreshedBody.pending).toContain('progress')
    expect(held).toHaveLength(0)
    expect(listJsonCalls()).toBe(1)

    const tasks = await harness.request(
      CHANGE_DETAIL_ROUTE,
      `?session=s1&name=add-auth&part=tasks&fresh=1&version=1&observe=${token}`,
    )
    const tasksBody = (await tasks.json()) as {
      taskFiles: Array<{ path: string; body: string }>
      version: number
    }
    expect(tasksBody.version).toBe(1)
    expect(tasksBody.taskFiles[0]?.body).toBe('- [x] one\n- [x] two\n')
    expect(held).toHaveLength(0)

    // The progress read starts one active list; the row re-read shares it.
    const progress = harness.request(
      CHANGE_DETAIL_ROUTE,
      `?session=s1&name=add-auth&part=progress&fresh=1&version=1&observe=${token}`,
    )
    await vi.waitFor(() => {
      expect(held).toHaveLength(1)
    })
    const row = harness.request(
      CHANGES_ROUTE,
      `?session=s1&row=add-auth&fresh=1&version=1&observe=${token}`,
    )
    expect(held).toHaveLength(1)
    complete(
      held[0] as FakeChild,
      0,
      listOutput(cwd, [{ name: 'add-auth', completedTasks: 2, totalTasks: 2, status: 'complete' }]),
    )
    const progressBody = (await (await progress).json()) as {
      progress: { status: string; completedTasks: number; totalTasks: number; phase: string }
      version: number
    }
    expect(progressBody.version).toBe(1)
    expect(progressBody.progress).toEqual({
      status: 'complete',
      completedTasks: 2,
      totalTasks: 2,
      phase: 'complete',
    })
    const rowBody = (await (await row).json()) as {
      row: { completedTasks: number; totalTasks: number; status: string }
      version: number
    }
    expect(rowBody.version).toBe(1)
    expect(rowBody.row).toMatchObject({ completedTasks: 2, totalTasks: 2, status: 'complete' })
    expect(listJsonCalls()).toBe(2)
  })

  it('refuses an archived active detail after an unrelated version advance', async () => {
    const cwd = workspace()
    const directory = writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nActive.\n',
      tasks: '- [x] one\n',
    })
    writeSpec(cwd, 'alpha', '# Alpha\n\n## Purpose\n\nShows it.\n')
    const harness = routeHarness(new Map([['s1', cwd]]))
    let archived = false
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--json') {
        return {
          stdout: listOutput(
            cwd,
            archived
              ? []
              : [{ name: 'add-auth', completedTasks: 1, totalTasks: 1, status: 'complete' }],
          ),
        }
      }
      if (command[0] === 'list' && command[1] === '--all') {
        return {
          stdout: listOutput(
            cwd,
            archived
              ? [
                  {
                    name: '2026-12-14-add-auth',
                    completedTasks: 1,
                    totalTasks: 1,
                    status: 'complete',
                    archived: true,
                  },
                ]
              : [{ name: 'add-auth', completedTasks: 1, totalTasks: 1, status: 'complete' }],
          ),
        }
      }
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, [{ id: 'alpha', requirementCount: 1 }]) }
      }
      if (command[0] === 'show') {
        const type = command[command.indexOf('--type') + 1]
        if (type === 'change') return { stdout: changeShowOutput(cwd, []) }
        if (type === 'spec') return { stdout: specShowOutput(cwd, 'alpha', 'Shows it.', []) }
      }
      if (command[0] === 'status') {
        return { stdout: statusOutput(cwd, 'add-auth', [join(directory, 'tasks.md')]) }
      }
      return undefined
    })
    const warm = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&fast=1&artifact=tasks',
    )
    expect(warm.status).toBe(200)
    expect(((await warm.json()) as { version: number }).version).toBe(0)

    // The change moves into the archive; an unrelated forced read advances the
    // version without refreshing the last confirmed active rows.
    rmSync(join(cwd, 'openspec', 'changes', 'add-auth'), { recursive: true, force: true })
    writeChange(cwd, '2026-12-14-add-auth', { tasks: '- [x] one\n' }, true)
    archived = true
    const advanced = await harness.request(
      CHANGES_ROUTE,
      '?session=s1&totals=1&segment=specs&fresh=1',
    )
    expect(advanced.status).toBe(200)
    expect(((await advanced.json()) as { version: number }).version).toBe(1)

    // The invalidation reload carries the displayed older version; membership
    // is revalidated so the removed active name is refused, not read stale.
    const refused = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&fast=1&artifact=tasks&fresh=1&version=0',
    )
    expect(refused.status).toBe(400)
    await expect(refused.json()).resolves.toEqual({
      error: unreportedChangeMessage('add-auth'),
      code: 'absent',
    })
  })

  it('reuses one capability inventory for the inventory, count and named validation', async () => {
    const cwd = workspace()
    writeSpec(cwd, 'alpha', '# Alpha\n\n## Purpose\n\nShows it.\n')
    writeSpec(cwd, 'beta', '# Beta\n\n## Purpose\n\nAlso shows it.\n')
    const harness = routeHarness(new Map([['s1', cwd]]))
    const children = spawnQueue()
    const inventoryPending = harness.request(SPECS_ROUTE, '?session=s1')
    expect(children).toHaveLength(2)
    complete(
      children[0] as FakeChild,
      0,
      specsOutput(cwd, [
        { id: 'alpha', requirementCount: 1 },
        { id: 'beta', requirementCount: 2 },
      ]),
    )
    complete(children[1] as FakeChild, 0, listOutput(cwd, []))
    const inventory = await inventoryPending
    expect(inventory.status).toBe(200)
    const inventoryBody = (await inventory.json()) as { capabilities: Array<{ id: string }> }
    expect(inventoryBody.capabilities.map((row) => row.id)).toEqual(['alpha', 'beta'])

    // The named capability reuses that inventory: no list call runs again.
    const fastChildren = spawnQueue()
    const fast = await harness.request(SPECS_ROUTE, '?session=s1&id=alpha&fast=1')
    expect(fast.status).toBe(200)
    expect(fastChildren).toHaveLength(0)
    const fastBody = (await fast.json()) as {
      capability: { id: string; body: string; purpose: string }
      pending: string[]
    }
    expect(fastBody.capability).toMatchObject({
      id: 'alpha',
      body: '# Alpha\n\n## Purpose\n\nShows it.\n',
      purpose: 'Shows it.',
    })
    expect(fastBody.pending).toEqual(['purpose', 'requirements', 'history', 'commit'])

    const restChildren = spawnQueue()
    const restPending = harness.request(SPECS_ROUTE, '?session=s1&id=alpha&rest=1')
    await vi.waitFor(() => {
      expect(restChildren).toHaveLength(1)
    })
    complete(
      restChildren[0] as FakeChild,
      0,
      specShowOutput(cwd, 'alpha', 'Shows it.', [
        requirement({ name: 'A', text: 'The system SHALL work.' }),
      ]),
    )
    const restBody = (await (await restPending).json()) as {
      extra: { requirements: unknown[]; history: unknown[] }
    }
    expect(restBody.extra.requirements).toEqual([
      { name: 'A', text: 'The system SHALL work.', scenarios: [] },
    ])
    expect(restBody.extra.history).toEqual([])
  })

  it('renders the capability body while its history read is pending', async () => {
    const cwd = workspace()
    writeSpec(cwd, 'alpha', '# Alpha\n\n## Purpose\n\nShows it.\n')
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [],
      capabilities: [{ id: 'alpha', requirementCount: 1 }],
    })
    // Warm the inventory first, then hold every later Git callback.
    const inventory = await harness.request(SPECS_ROUTE, '?session=s1')
    expect(inventory.status).toBe(200)
    await inventory.json()

    const held: Array<() => void> = []
    let gitCalls = 0
    execFileMock.mockImplementation(
      (
        _file: string,
        _args: string[],
        _options: unknown,
        callback: (error: Error | null, stdout?: string) => void,
      ) => {
        const call = gitCalls
        gitCalls += 1
        held.push(() =>
          call === 0
            ? callback(
                null,
                '\0abc1234\t2026-11-01T10:00:00+03:00\tcommit\nopenspec/specs/alpha/spec.md\n',
              )
            : callback(new Error('no remote')),
        )
      },
    )
    const restChildren = spawnQueue()
    const restPending = harness.request(SPECS_ROUTE, '?session=s1&id=alpha&rest=1')
    await vi.waitFor(() => {
      expect(restChildren).toHaveLength(1)
    })
    complete(
      restChildren[0] as FakeChild,
      0,
      specShowOutput(cwd, 'alpha', '', [
        requirement({ name: 'A', text: 'The system SHALL work.' }),
      ]),
    )
    await vi.waitFor(() => {
      expect(held.length).toBeGreaterThanOrEqual(1)
    })

    // The accepted body and requirement count are already available.
    const fast = await harness.request(SPECS_ROUTE, '?session=s1&id=alpha&fast=1')
    expect(fast.status).toBe(200)
    const fastBody = (await fast.json()) as { capability: { body: string } }
    expect(fastBody.capability.body).toContain('# Alpha')

    // Release the log read, then the origin-remote read it starts next.
    for (let index = 0; index < 2; index += 1) {
      await vi.waitFor(() => {
        expect(held.length).toBeGreaterThan(0)
      })
      held.shift()?.()
    }
    const rest = await restPending
    expect(rest.status).toBe(200)
  })

  it('bounds the purpose fallback, reuses it across a write and renews an edited spec', async () => {
    const cwd = workspace()
    const ids = ['a', 'b', 'c', 'd', 'e', 'f']
    for (const id of ids) writeSpec(cwd, id, `# ${id}\n`)
    const harness = routeHarness(new Map([['s1', cwd]]))
    const children = spawnQueue()
    const pending = harness.request(SPECS_ROUTE, '?session=s1')
    expect(children).toHaveLength(2)
    complete(
      children[0] as FakeChild,
      0,
      specsOutput(
        cwd,
        ids.map((id) => ({ id, requirementCount: 1 })),
      ),
    )
    complete(children[1] as FakeChild, 0, listOutput(cwd, []))
    await vi.waitFor(() => {
      expect(children).toHaveLength(6)
    })
    // At most four `show --type spec` fallbacks run at once.
    expect(children).toHaveLength(6)
    const shows = children.slice(2)
    for (const child of shows.slice(0, 4)) {
      complete(child as FakeChild, 0, specShowOutput(cwd, 'x', 'Overview.', []))
    }
    await vi.waitFor(() => {
      expect(children).toHaveLength(8)
    })
    for (const child of children.slice(6)) {
      complete(child as FakeChild, 0, specShowOutput(cwd, 'x', 'Overview.', []))
    }
    const response = await pending
    expect(response.status).toBe(200)
    const body = (await response.json()) as { capabilities: Array<{ purpose: string }> }
    expect(body.capabilities.map((row) => row.purpose)).toEqual(ids.map(() => 'Overview.'))
    const counts = spawnMock.mock.calls.length

    // A warm inventory reuses every successful fallback without a CLI run.
    const warm = await harness.request(SPECS_ROUTE, '?session=s1')
    expect(warm.status).toBe(200)
    expect(spawnMock.mock.calls.length).toBe(counts)

    // A write invalidates the inventory version, not an unchanged spec's
    // overview: the fresh inventory runs the two CLI lists and no fallback.
    const freshChildren = spawnQueue()
    const fresh = harness.request(SPECS_ROUTE, '?session=s1&fresh=1&version=0')
    await vi.waitFor(() => {
      expect(freshChildren).toHaveLength(2)
    })
    complete(
      freshChildren[0] as FakeChild,
      0,
      specsOutput(
        cwd,
        ids.map((id) => ({ id, requirementCount: 1 })),
      ),
    )
    complete(freshChildren[1] as FakeChild, 0, listOutput(cwd, []))
    expect((await fresh).status).toBe(200)
    expect(freshChildren).toHaveLength(2)
    expect(spawnedCommands().filter((command) => command[0] === 'show')).toHaveLength(6)

    // Editing one spec renews only that overview.
    setModified(join(cwd, 'openspec', 'specs', 'c', 'spec.md'), AT_13)
    const editChildren = spawnQueue()
    const edited = harness.request(SPECS_ROUTE, '?session=s1&fresh=1&version=1')
    await vi.waitFor(() => {
      expect(editChildren).toHaveLength(2)
    })
    complete(
      editChildren[0] as FakeChild,
      0,
      specsOutput(
        cwd,
        ids.map((id) => ({ id, requirementCount: 1 })),
      ),
    )
    complete(editChildren[1] as FakeChild, 0, listOutput(cwd, []))
    await vi.waitFor(() => {
      expect(editChildren).toHaveLength(3)
    })
    complete(editChildren[2] as FakeChild, 0, specShowOutput(cwd, 'c', 'Overview.', []))
    expect((await edited).status).toBe(200)
    const showCommands = spawnedCommands().filter((command) => command[0] === 'show')
    expect(showCommands).toHaveLength(7)
    expect(showCommands.at(-1)?.[1]).toBe('c')
  })

  it('retries a failed purpose fallback and renews it after a spec edit', async () => {
    const cwd = workspace()
    const spec = writeSpec(cwd, 'alpha', '# Alpha\n\nNo purpose here.\n')
    let showFails = true
    const showCalls = (): number =>
      spawnedCommands().filter((command) => command[0] === 'show' && command[4] === 'spec').length
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, [{ id: 'alpha', requirementCount: 1 }]) }
      }
      if (command[0] === 'list') return { stdout: listOutput(cwd, []) }
      if (command[0] === 'show') {
        return showFails
          ? { stdout: '', code: 1, stderr: 'the CLI is unavailable' }
          : { stdout: specShowOutput(cwd, 'alpha', 'The CLI overview.', []) }
      }
      return undefined
    })
    const harness = routeHarness(new Map([['s1', cwd]]))
    const purposeOf = async (request: Promise<Response>): Promise<string> => {
      const response = await request
      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        capabilities: Array<{ purpose: string }>
      }
      return body.capabilities[0]?.purpose ?? 'missing'
    }

    // A failed fallback is a failed read: an empty purpose is never stored.
    const failed = await harness.request(SPECS_ROUTE, '?session=s1')
    expect(failed.status).toBe(500)
    expect(((await failed.json()) as { error: string }).error).toContain('the CLI is unavailable')
    expect(showCalls()).toBe(1)

    // Retry after the cause is fixed runs the fallback again.
    showFails = false
    expect(await purposeOf(harness.request(SPECS_ROUTE, '?session=s1&fresh=1&version=0'))).toBe(
      'The CLI overview.',
    )
    expect(showCalls()).toBe(2)

    // The successful overview is reused while its own spec file is unchanged.
    expect(await purposeOf(harness.request(SPECS_ROUTE, '?session=s1'))).toBe('The CLI overview.')
    expect(showCalls()).toBe(2)

    // Editing the spec renews that fallback even though nothing else changed.
    writeFileSync(spec, '# Alpha\n\nStill no purpose, now edited.\n')
    utimesSync(spec, new Date(AT_13), new Date(AT_13))
    expect(await purposeOf(harness.request(SPECS_ROUTE, '?session=s1&fresh=1&version=1'))).toBe(
      'The CLI overview.',
    )
    expect(showCalls()).toBe(3)
  })

  it('serves the capability inventory with purpose and provenance', async () => {
    const cwd = workspace()
    writeSpec(cwd, 'alpha', '# Alpha\n\n## Purpose\n\nShows it.\n')
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [],
      capabilities: [{ id: 'alpha', requirementCount: 2 }],
    })
    const response = await harness.request(SPECS_ROUTE, '?session=s1')
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      capabilities: Array<{ id: string; purpose: string; lastChange: unknown }>
    }
    expect(body.capabilities).toEqual([
      expect.objectContaining({ id: 'alpha', purpose: 'Shows it.', lastChange: null }),
    ])
  })

  it('serves one capability with structured requirements and history', async () => {
    const cwd = workspace()
    writeSpec(cwd, 'alpha', '# Alpha\n\n## Purpose\n\nShows it.\n')
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [],
      capabilities: [{ id: 'alpha', requirementCount: 1 }],
      spec: {
        overview: 'Overview.',
        requirements: [requirement({ name: 'A', text: 'The system SHALL work.' })],
      },
    })
    const response = await harness.request(SPECS_ROUTE, '?session=s1&id=alpha')
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      capability: { purpose: string; requirements: unknown[]; history: unknown[] }
    }
    expect(body.capability.purpose).toBe('Shows it.')
    expect(body.capability.requirements).toEqual([
      { name: 'A', text: 'The system SHALL work.', scenarios: [] },
    ])
    expect(body.capability.history).toEqual([])
  })

  it('requires a live session on every route without running the CLI', async () => {
    const harness = routeHarness(new Map())
    for (const path of [CHANGES_ROUTE, CHANGE_DETAIL_ROUTE, SPECS_ROUTE]) {
      const missing = await harness.request(path, '')
      expect(missing.status).toBe(400)
      await expect(missing.json()).resolves.toEqual({
        error: 'A session id is required.',
        code: 'session',
      })
      const unknown = await harness.request(path, '?session=missing')
      expect(unknown.status).toBe(400)
      await expect(unknown.json()).resolves.toEqual({
        error: 'The session is not live in this host.',
        code: 'session',
      })
    }
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('rejects a missing change name and a blank capability id', async () => {
    const cwd = workspace()
    const harness = routeHarness(new Map([['s1', cwd]]))
    const change = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1')
    expect(change.status).toBe(400)
    await expect(change.json()).resolves.toEqual({ error: 'A change name is required.' })
    const capability = await harness.request(SPECS_ROUTE, '?session=s1&id=')
    expect(capability.status).toBe(400)
    await expect(capability.json()).resolves.toEqual({ error: 'A capability id is required.' })
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('returns 400 for an item the CLI does not report', async () => {
    const cwd = workspace()
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, { rows: [], capabilities: [] })
    const change = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth')
    expect(change.status).toBe(400)
    await expect(change.json()).resolves.toEqual({
      error: unreportedChangeMessage('add-auth'),
      code: 'absent',
    })
    // Only the active family list ran; no named show or status call reached the CLI.
    expect(spawnedCommands()).toEqual([['list', '--json']])

    const capability = await harness.request(SPECS_ROUTE, '?session=s1&id=missing')
    expect(capability.status).toBe(400)
    await expect(capability.json()).resolves.toEqual({
      error: unreportedCapabilityMessage('missing'),
      code: 'absent',
    })
    expect(spawnedCommands()).toEqual([
      ['list', '--json'],
      ['list', '--specs', '--json'],
    ])
  })

  it('returns the CLI failure as a readable 500 cause', async () => {
    const cwd = workspace()
    const harness = routeHarness(new Map([['s1', cwd]]))
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--json') {
        return { stdout: '', code: 1, stderr: 'not a valid workspace' }
      }
      return { stdout: '', code: 1, stderr: 'inventory unavailable' }
    })
    const change = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth')
    expect(change.status).toBe(500)
    await expect(change.json()).resolves.toEqual({
      error: '`openspec list` failed: not a valid workspace',
    })

    const inventory = await harness.request(SPECS_ROUTE, '?session=s1')
    expect(inventory.status).toBe(500)
    await expect(inventory.json()).resolves.toEqual({
      error: '`openspec list --specs` failed: inventory unavailable',
    })
  })

  it('returns an unreadable artifact cause as a 500', async () => {
    const cwd = workspace()
    const directory = join(cwd, 'openspec', 'changes', 'add-auth')
    mkdirSync(join(directory, 'proposal.md'), { recursive: true })
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [{ name: 'add-auth', completedTasks: 0, totalTasks: 0, status: 'no-tasks' }],
    })
    const response = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth')
    expect(response.status).toBe(500)
    const body = (await response.json()) as { error: string }
    expect(body.error).toContain('Could not read the OpenSpec artifact')
    expect(body.error).toContain('proposal.md')
  })

  it('keeps every view working when git is unavailable', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [{ name: 'add-auth', completedTasks: 0, totalTasks: 0, status: 'no-tasks' }],
    })
    const response = await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth')
    expect(response.status).toBe(200)
    const body = (await response.json()) as { change: { commit: unknown } }
    expect(body.change.commit).toBeNull()
  })

  it('reports a missing local root on the specs route without running the CLI', async () => {
    const cwd = workspace(false)
    const harness = routeHarness(new Map([['s1', cwd]]))
    const response = await harness.request(SPECS_ROUTE, '?session=s1')
    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({ error: NO_LOCAL_ROOT_MESSAGE, code: 'root' })
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('ignores request text other than the session and the item name', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    const harness = routeHarness(new Map([['s1', cwd]]))
    serveDetail(cwd, {
      rows: [{ name: 'add-auth', completedTasks: 0, totalTasks: 0, status: 'no-tasks' }],
    })
    const response = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&path=/etc/passwd&name=../evil',
    )
    expect(response.status).toBe(200)
    expect(spawnMock.mock.calls[0]?.[2]).toMatchObject({ cwd })
  })

  it('waits for late Host services and registers the three routes when they appear', () => {
    const registered: FetchRoute[] = []
    const disposers: (() => void)[] = []
    const services: Record<string, unknown> = {
      connection: {
        fetch: {
          register(route: FetchRoute) {
            registered.push(route)
            return () => {
              const index = registered.indexOf(route)
              if (index !== -1) registered.splice(index, 1)
            }
          },
        },
      },
      agents: { get: () => undefined },
      workingDirectory: { get: () => '' },
    }
    const serviceCtx = {
      get(name: string) {
        return services[name]
      },
      effect(callback: () => () => void) {
        const dispose = callback()
        disposers.push(dispose)
        return dispose
      },
    }
    let deps: readonly string[] | undefined
    let runInjected: ((serviceCtx: unknown) => void) | undefined
    const ctx = {
      get() {
        return undefined
      },
      inject(received: readonly string[], callback: (serviceCtx: unknown) => void) {
        deps = received
        runInjected = callback
        return { dispose() {} }
      },
    }

    registerChangeRoute(ctx as never, testRuntime())
    expect(registered).toEqual([])
    expect(deps).toEqual(['connection', 'agents', 'workingDirectory'])
    expect(runInjected).toBeDefined()

    runInjected?.(serviceCtx)
    expect(registered.map((route) => route.path)).toEqual([
      CHANGES_ROUTE,
      CHANGE_DETAIL_ROUTE,
      SPECS_ROUTE,
    ])
    for (const route of registered) {
      expect(route).toMatchObject({
        methods: route.path === CHANGES_ROUTE ? ['GET', 'POST'] : ['GET'],
        requestBody: 'buffered',
      })
    }
    for (const dispose of disposers) dispose()
    expect(registered).toEqual([])
  })

  it('registers immediately and never injects when the Host services already exist', () => {
    const registered: string[] = []
    let injectCalled = false
    const services: Record<string, unknown> = {
      connection: {
        fetch: {
          register(route: FetchRoute) {
            registered.push(route.path)
            return () => {}
          },
        },
      },
      agents: { get: () => undefined },
      workingDirectory: { get: () => '' },
    }
    const ctx = {
      get(name: string) {
        return services[name]
      },
      effect(callback: () => () => void) {
        return callback()
      },
      inject() {
        injectCalled = true
      },
    }
    registerChangeRoute(ctx as never, testRuntime())
    expect(registered).toEqual([CHANGES_ROUTE, CHANGE_DETAIL_ROUTE, SPECS_ROUTE])
    expect(injectCalled).toBe(false)
  })

  it('registers nothing on a host without the connection fetch registry', () => {
    const registered: string[] = []
    const partial = {
      get(name: string) {
        if (name !== 'connection') return undefined
        return {
          fetch: {
            register(route: FetchRoute) {
              registered.push(route.path)
            },
          },
        }
      },
    }
    expect(() => registerChangeRoute(partial as never, testRuntime())).not.toThrow()
    expect(registered).toEqual([])
    expect(() =>
      registerChangeRoute({ get: () => undefined } as never, testRuntime()),
    ).not.toThrow()
  })
})

describe('spec-review regressions', () => {
  it('refuses stale membership reads after the name leaves the active CLI list', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    let active = true
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--json') {
        return {
          stdout: listOutput(
            cwd,
            active
              ? [{ name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' }]
              : [],
          ),
        }
      }
      if (command[0] === 'list' && command[1] === '--specs') {
        return { stdout: specsOutput(cwd, []) }
      }
      return undefined
    })
    const harness = routeHarness(
      new Map([
        ['s1', cwd],
        ['s2', cwd],
      ]),
    )
    const listCalls = (): number =>
      spawnedCommands().filter((command) => command[0] === 'list' && command[1] === '--json').length
    expect((await harness.request(CHANGES_ROUTE, '?session=s1&active=1')).status).toBe(200)
    const before = listCalls()
    active = false
    const totals = await harness.request(
      CHANGES_ROUTE,
      '?session=s2&totals=1&segment=specs&fresh=1',
    )
    expect((await totals.json()) as { version: number }).toMatchObject({ version: 1 })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const bodies = await harness.request(
        CHANGE_DETAIL_ROUTE,
        '?session=s2&name=add-auth&part=bodies',
      )
      expect(bodies.status).toBe(400)
      await expect(bodies.json()).resolves.toEqual({
        error: unreportedChangeMessage('add-auth'),
        code: 'absent',
      })
    }
    expect(listCalls()).toBeGreaterThan(before)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const fast = await harness.request(
        CHANGE_DETAIL_ROUTE,
        '?session=s2&name=add-auth&fast=1&artifact=proposal&fresh=1',
      )
      expect(fast.status).toBe(400)
      await expect(fast.json()).resolves.toEqual({
        error: unreportedChangeMessage('add-auth'),
        code: 'absent',
      })
    }
    const progress = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s2&name=add-auth&part=progress',
    )
    expect(progress.status).toBe(400)
  })

  it('retains last-confirmed values only for membership reads', async () => {
    const cwd = workspace()
    const reads = new WorkspaceReads()
    for (let index = 0; index < 20; index += 1) {
      await reads.read(cwd, `cap-${String(index)}`, async () => index)
    }
    expect(reads.lastConfirmed(cwd, 'cap-0')).toBeUndefined()
    expect(reads.lastConfirmed(cwd, 'cap-19')).toBeUndefined()
    const rows = { changes: [], archived: [] }
    await reads.read(cwd, 'rows', async () => rows)
    await reads.read(cwd, 'activeRows', async () => [])
    reads.invalidate(cwd)
    expect(reads.lastConfirmed(cwd, 'rows')).toEqual(rows)
    expect(reads.lastConfirmed(cwd, 'activeRows')).toEqual([])
    expect(reads.retained(cwd, 'rows')).toBeUndefined()
  })

  it('joins the current version when an obsolete read rejects', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    const reads = new WorkspaceReads()
    const children = spawnQueue()
    const rowsOf = (name: string, completedTasks: number) => ({
      changes: [
        {
          name,
          completedTasks,
          totalTasks: 1,
          status: 'in-progress' as const,
          modified: '2026-11-05T00:00:00.000Z',
          archived: false,
        },
      ],
      archived: [],
    })
    const oldest = reads.read(cwd, 'rows', () => readWorkspaceChangeRows(cwd))
    reads.invalidate(cwd)
    const newer = reads.read(cwd, 'rows', () => readWorkspaceChangeRows(cwd))
    reads.invalidate(cwd)
    const newest = reads.read(cwd, 'rows', () => readWorkspaceChangeRows(cwd))
    expect(children).toHaveLength(3)
    const newestRows = rowsOf('newest', 1)
    complete(children[2] as FakeChild, 0, listOutput(cwd, [...newestRows.changes]))
    complete(
      children[1] as FakeChild,
      0,
      listOutput(cwd, [
        {
          name: 'second',
          completedTasks: 0,
          totalTasks: 1,
          status: 'in-progress',
          archived: false,
        },
      ]),
    )
    complete(children[0] as FakeChild, 1, '', 'the oldest CLI read failed')
    await expect(newest).resolves.toEqual({ version: 2, value: newestRows })
    await expect(newer).resolves.toEqual({ version: 2, value: newestRows })
    await expect(oldest).resolves.toEqual({ version: 2, value: newestRows })
  })

  it('retries a stale route read from the current version without another CLI run', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    const harness = routeHarness(
      new Map([
        ['s1', cwd],
        ['s2', cwd],
      ]),
    )
    const children = spawnQueue()
    const rowsJson = (completed: number): string =>
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: completed, totalTasks: 2, status: 'in-progress' },
      ])
    const warm = harness.request(CHANGES_ROUTE, '?session=s1&active=1')
    expect(children).toHaveLength(1)
    complete(children[0] as FakeChild, 0, rowsJson(1))
    expect((await (await warm).json()) as { version: number }).toMatchObject({ version: 0 })
    const tokenA = encodeURIComponent('openspec/changes/add-auth/tasks.md@v1')
    const tokenB = encodeURIComponent('openspec/changes/add-auth/tasks.md@v2')
    const save1 = harness.request(
      CHANGES_ROUTE,
      `?session=s1&active=1&fresh=1&version=0&observe=${tokenA}`,
    )
    expect(children).toHaveLength(2)
    const row1 = harness.request(
      CHANGES_ROUTE,
      `?session=s1&row=add-auth&fresh=1&version=0&observe=${tokenB}`,
    )
    expect(children).toHaveLength(3)
    const row2 = harness.request(
      CHANGES_ROUTE,
      `?session=s2&row=add-auth&fresh=1&version=0&observe=${tokenB}`,
    )
    expect(children).toHaveLength(3)
    complete(children[2] as FakeChild, 0, rowsJson(2))
    expect((await (await row1).json()) as { version: number }).toMatchObject({ version: 2 })
    expect((await (await row2).json()) as { version: number }).toMatchObject({ version: 2 })
    complete(children[1] as FakeChild, 0, rowsJson(1))
    const save1Body = (await (await save1).json()) as {
      changes: Array<{ completedTasks: number }>
      version: number
    }
    expect(save1Body.version).toBe(2)
    expect(save1Body.changes[0]?.completedTasks).toBe(2)
    expect(children).toHaveLength(3)
  })

  it('drops warmed archive and spec caches when a row check finds the change archived', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nActive.\n',
      specs: { beta: '# Delta\n\n### Requirement: Beta\n\nText.\n' },
    })
    writeSpec(cwd, 'alpha', '# Alpha\n\n## Purpose\n\nShows it.\n')
    writeChange(
      cwd,
      '2026-10-01-alpha-old',
      {
        proposal: '# Old.\n',
        specs: { alpha: '# Delta\n\n### Requirement: Alpha\n\nOld.\n' },
      },
      true,
    )
    let archived = false
    let synced = false
    let activeListCalls = 0
    let cliCalls = 0
    autoCli((args) => {
      cliCalls += 1
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--all' && command[2] === '--json') {
        return {
          stdout: listOutput(
            cwd,
            archived
              ? [
                  {
                    name: '2026-11-11-add-auth',
                    completedTasks: 1,
                    totalTasks: 1,
                    status: 'complete',
                    archived: true,
                  },
                  {
                    name: '2026-10-01-alpha-old',
                    completedTasks: 5,
                    totalTasks: 5,
                    status: 'complete',
                    archived: true,
                  },
                ]
              : [
                  { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
                  {
                    name: '2026-10-01-alpha-old',
                    completedTasks: 5,
                    totalTasks: 5,
                    status: 'complete',
                    archived: true,
                  },
                ],
          ),
        }
      }
      if (command[0] === 'list' && command[1] === '--specs' && command[2] === '--json') {
        return {
          stdout: specsOutput(
            cwd,
            synced
              ? [
                  { id: 'alpha', requirementCount: 1 },
                  { id: 'beta', requirementCount: 1 },
                ]
              : [{ id: 'alpha', requirementCount: 1 }],
          ),
        }
      }
      if (command[0] === 'list' && command[1] === '--json') {
        activeListCalls += 1
        return {
          stdout: listOutput(
            cwd,
            archived
              ? []
              : [{ name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' }],
          ),
        }
      }
      return undefined
    })
    const gate = new ReviewGate({
      workspaceOf: () => cwd,
      changesOf: () => ['add-auth'],
      evaluateCanonical: async () => ({ state: 'pending', reason: 'review pending' }),
    })
    const harness = routeHarness(
      new Map([
        ['s1', cwd],
        ['s2', cwd],
      ]),
      gate,
    )
    const warm = await harness.request(SPECS_ROUTE, '?session=s1')
    expect(warm.status).toBe(200)
    const warmBody = (await warm.json()) as {
      capabilities: Array<{ id: string; lastChange: { name: string } | null }>
      version: number
    }
    expect(warmBody.version).toBe(0)
    expect(warmBody.capabilities.map((row) => row.id)).toEqual(['alpha'])
    expect(warmBody.capabilities[0]?.lastChange?.name).toBe('2026-10-01-alpha-old')

    // External archive + spec sync: the change folder moves and beta is synced.
    archived = true
    synced = true
    renameSync(
      join(cwd, 'openspec', 'changes', 'add-auth'),
      join(cwd, 'openspec', 'changes', 'archive', '2026-11-11-add-auth'),
    )
    writeSpec(cwd, 'beta', '# Beta\n\n## Purpose\n\nSynced.\n')
    const token = encodeURIComponent('openspec/changes/add-auth@absent:v1')
    const row = await harness.request(
      CHANGES_ROUTE,
      `?session=s1&row=add-auth&fresh=1&version=0&observe=${token}`,
    )
    expect(row.status).toBe(200)
    const rowBody = (await row.json()) as { row: null; removed?: boolean; version: number }
    expect(rowBody.row).toBeNull()
    expect(rowBody.version).toBe(2)
    // Joining the current version must not expose the old v0 capability or producer caches.
    const specs = await harness.request(SPECS_ROUTE, '?session=s1')
    expect(specs.status).toBe(200)
    const specsBody = (await specs.json()) as {
      capabilities: Array<{ id: string; lastChange: { name: string } | null }>
      version: number
    }
    expect(specsBody.version).toBe(2)
    expect(specsBody.capabilities.map((row) => row.id)).toEqual(['alpha', 'beta'])
    expect(specsBody.capabilities.find((row) => row.id === 'beta')?.lastChange?.name).toBe(
      '2026-11-11-add-auth',
    )
    expect(specsBody.capabilities.find((row) => row.id === 'alpha')?.lastChange?.name).toBe(
      '2026-10-01-alpha-old',
    )
    const archive = await harness.request(CHANGES_ROUTE, '?session=s1&archive=1')
    expect(archive.status).toBe(200)
    const archiveBody = (await archive.json()) as {
      archived: Array<{ name: string }>
      version: number
    }
    expect(archiveBody.version).toBe(2)
    expect(archiveBody.archived.map((row) => row.name)).toEqual([
      '2026-11-11-add-auth',
      '2026-10-01-alpha-old',
    ])
    expect(activeListCalls).toBe(2)
    const callsAfterWarm = cliCalls
    const duplicate = await harness.request(
      CHANGES_ROUTE,
      `?session=s2&row=add-auth&fresh=1&version=2&observe=${token}`,
    )
    expect(duplicate.status).toBe(200)
    await expect(duplicate.json()).resolves.toMatchObject({ row: null, version: 2 })
    const joined = await harness.request(CHANGES_ROUTE, '?session=s2&row=add-auth')
    expect(joined.status).toBe(200)
    await expect(joined.json()).resolves.toMatchObject({ row: null, version: 2 })
    expect(activeListCalls).toBe(2)
    expect(cliCalls).toBe(callsAfterWarm)
    gate.dispose()
  })

  it('re-reads current state when an old workspace-state read finishes last', async () => {
    const cwd = workspace()
    const reads = new WorkspaceReads()
    let finishOld: ((value: { changes: []; archived: [] }) => void) | undefined
    const old = reads.read(
      cwd,
      'rows',
      () =>
        new Promise<{ changes: []; archived: [] }>((resolve) => {
          finishOld = resolve
        }),
    )
    for (let index = 0; index < 32; index += 1) {
      await reads.read(`virtual-${String(index)}`, 'rows', async () => ({
        changes: [],
        archived: [],
      }))
    }
    reads.invalidate(cwd)
    const freshRows = { changes: [], archived: [] }
    await reads.read(cwd, 'rows', async () => freshRows)
    finishOld?.({ changes: [], archived: [] })
    await expect(old).resolves.toEqual({ version: 1, value: freshRows })
  })

  it('rejects a cached detail after the local root disappears without running the CLI', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--json') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
          ]),
        }
      }
      return undefined
    })
    const harness = routeHarness(new Map([['s1', cwd]]))
    const warm = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&fast=1&artifact=proposal',
    )
    expect(warm.status).toBe(200)
    const calls = spawnMock.mock.calls.length
    rmSync(join(cwd, 'openspec'), { recursive: true, force: true })
    const lost = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&fast=1&artifact=proposal',
    )
    expect(lost.status).toBe(500)
    await expect(lost.json()).resolves.toEqual({ error: NO_LOCAL_ROOT_MESSAGE, code: 'root' })
    expect(spawnMock.mock.calls.length).toBe(calls)
  })

  it('treats a late duplicate observation token as applied and ignores supersets as one batch', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    writeChange(cwd, 'other', { proposal: '# Why\n\nOther.\n' })
    const harness = routeHarness(
      new Map([
        ['s1', cwd],
        ['s2', cwd],
      ]),
    )
    const children = spawnQueue()
    const rowsJson = (a: number, b: number): string =>
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: a, totalTasks: 2, status: 'in-progress' },
        { name: 'other', completedTasks: b, totalTasks: 2, status: 'in-progress' },
      ])
    const tokenA = encodeURIComponent('openspec/changes/add-auth/tasks.md@v1')
    const tokenB = encodeURIComponent('openspec/changes/other/tasks.md@v1')
    const saveA = harness.request(CHANGES_ROUTE, `?session=s1&active=1&fresh=1&observe=${tokenA}`)
    expect(children).toHaveLength(1)
    const saveB = harness.request(CHANGES_ROUTE, `?session=s2&active=1&fresh=1&observe=${tokenB}`)
    expect(children).toHaveLength(2)
    // A super-set of the batch arrives from the detail view after A: one batch,
    // no third version and no third CLI.
    const batch = harness.request(
      CHANGES_ROUTE,
      `?session=s1&active=1&fresh=1&observe=${encodeURIComponent('openspec/changes/add-auth/tasks.md@v1\nopenspec/changes/other/tasks.md@v1')}`,
    )
    // A late duplicate of A after B must not advance or spawn again.
    const lateA = harness.request(CHANGES_ROUTE, `?session=s2&active=1&fresh=1&observe=${tokenA}`)
    expect(children).toHaveLength(2)
    complete(children[1] as FakeChild, 0, rowsJson(2, 2))
    complete(children[0] as FakeChild, 0, rowsJson(1, 1))
    for (const response of [saveA, saveB, batch, lateA]) {
      const body = (await (await response).json()) as {
        version: number
        changes: Array<{ completedTasks: number }>
      }
      expect(body.version).toBe(2)
      expect(body.changes.map((row) => row.completedTasks)).toEqual([2, 2])
    }
  })

  it('serves a duplicate save card before the active CLI finishes and joins its progress', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Why\n\nActive.\n' })
    const harness = routeHarness(
      new Map([
        ['s1', cwd],
        ['s2', cwd],
      ]),
    )
    const children = spawnQueue()
    const rowsJson = (completed: number): string =>
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: completed, totalTasks: 2, status: 'in-progress' },
      ])
    const warm = harness.request(CHANGES_ROUTE, '?session=s1&active=1')
    complete(children[0] as FakeChild, 0, rowsJson(1))
    await (await warm).json()
    const token = encodeURIComponent('openspec/changes/add-auth/tasks.md@v2')
    const list = harness.request(
      CHANGES_ROUTE,
      `?session=s1&active=1&fresh=1&version=0&observe=${token}`,
    )
    expect(children).toHaveLength(2)
    const card = await harness.request(
      CHANGE_DETAIL_ROUTE,
      `?session=s2&name=add-auth&fast=1&artifact=tasks&fresh=1&version=0&observe=${token}`,
    )
    expect(card.status).toBe(200)
    expect(children).toHaveLength(2)
    const progress = harness.request(
      CHANGE_DETAIL_ROUTE,
      `?session=s2&name=add-auth&part=progress&fresh=1&version=1&observe=${token}`,
    )
    expect(children).toHaveLength(2)
    complete(children[1] as FakeChild, 0, rowsJson(2))
    const progressBody = (await (await progress).json()) as { progress: { completedTasks: number } }
    expect(progressBody.progress.completedTasks).toBe(2)
    expect((await (await list).json()) as { version: number }).toMatchObject({ version: 1 })
  })

  it('updates a saved delta text, capabilities and requirement counts on the affected row only', async () => {
    const cwd = workspace()
    const directory = writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nActive.\n',
      specs: { auth: '# Delta\n\n### Requirement: One\n\nText.\n' },
    })
    writeChange(cwd, 'other', {
      proposal: '# Why\n\nOther.\n',
      specs: { other: '# Other\n\n### Requirement: Other\n\nText.\n' },
    })
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--json') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
            { name: 'other', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
          ]),
        }
      }
      return undefined
    })
    const harness = routeHarness(new Map([['s1', cwd]]))
    const warm = await harness.request(CHANGES_ROUTE, '?session=s1&active=1')
    const warmBody = (await warm.json()) as {
      changes: Array<{
        name: string
        requirementCount: number
        deltaCapabilities: string[]
        summary: string
      }>
    }
    const before = warmBody.changes.find((row) => row.name === 'add-auth')
    expect(before).toMatchObject({ requirementCount: 1, deltaCapabilities: ['auth'] })
    writeFileSync(
      join(directory, 'specs', 'auth', 'spec.md'),
      '# Delta\n\n### Requirement: One\n\n### Requirement: Two\n',
    )
    const row = await harness.request(
      CHANGES_ROUTE,
      `?session=s1&row=add-auth&fresh=1&version=0&observe=${encodeURIComponent('openspec/changes/add-auth/specs/auth/spec.md@v2')}`,
    )
    expect(row.status).toBe(200)
    const rowBody = (await row.json()) as {
      row: { requirementCount: number; deltaCapabilities: string[]; summary: string }
    }
    expect(rowBody.row).toMatchObject({
      requirementCount: 2,
      deltaCapabilities: ['auth'],
      summary: 'Active.',
    })
    expect(spawnedCommands()).toEqual([
      ['list', '--json'],
      ['list', '--json'],
    ])
  })
})

describe('section1 fresh findings', () => {
  it('does not serve cached save previews after a negative membership confirmation', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', {
      proposal: '# Proposal\n\n## Why\n\nSaved known text.\n',
      tasks: '- [x] one\n- [ ] two\n',
    })
    const harness = routeHarness(
      new Map([
        ['s1', cwd],
        ['s2', cwd],
      ]),
    )
    const children = spawnQueue()
    const warm = harness.request(CHANGES_ROUTE, '?session=s1&active=1')
    expect(children).toHaveLength(1)
    complete(
      children[0] as FakeChild,
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 1, totalTasks: 2, status: 'in-progress' },
      ]),
    )
    await (await warm).json()
    const token = encodeURIComponent('openspec/changes/add-auth/proposal.md@v2')
    const saveList = harness.request(
      CHANGES_ROUTE,
      `?session=s1&active=1&fresh=1&version=0&observe=${token}`,
    )
    expect(children).toHaveLength(2)
    const fast = await harness.request(
      CHANGE_DETAIL_ROUTE,
      `?session=s2&name=add-auth&fast=1&artifact=proposal&fresh=1&version=0&observe=${token}`,
    )
    expect(fast.status).toBe(200)
    const fastBody = (await fast.json()) as { change: { artifacts: { proposal: string | null } } }
    expect(fastBody.change.artifacts.proposal).toContain('Saved known text.')
    expect(children).toHaveLength(2)
    const bodies = await harness.request(
      CHANGE_DETAIL_ROUTE,
      `?session=s2&name=add-auth&part=bodies&fresh=1&version=1&observe=${token}`,
    )
    expect(bodies.status).toBe(200)
    expect(children).toHaveLength(2)

    // The replacement CLI list is empty at version 1: the previews above were
    // only provisional and must not satisfy later ordinary requests.
    complete(children[1] as FakeChild, 0, listOutput(cwd, []))
    expect((await (await saveList).json()) as { changes: unknown[] }).toMatchObject({ changes: [] })
    const progress = await harness.request(
      CHANGE_DETAIL_ROUTE,
      `?session=s2&name=add-auth&part=progress&fresh=1&version=1&observe=${token}`,
    )
    expect(progress.status).toBe(400)
    for (const query of [
      '?session=s2&name=add-auth&fast=1&artifact=proposal',
      '?session=s2&name=add-auth&part=bodies',
    ]) {
      const refused = await harness.request(CHANGE_DETAIL_ROUTE, query)
      expect(refused.status).toBe(400)
      await expect(refused.json()).resolves.toEqual({
        error: unreportedChangeMessage('add-auth'),
        code: 'absent',
      })
    }
    expect(children).toHaveLength(2)
    // A forced fresh read invalidates first and checks the name against its own
    // single new CLI result, which is still empty here.
    const forced = harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s2&name=add-auth&fast=1&artifact=proposal&fresh=1',
    )
    expect(children).toHaveLength(3)
    complete(children[2] as FakeChild, 0, listOutput(cwd, []))
    const refusedFresh = await forced
    expect(refusedFresh.status).toBe(400)
    await expect(refusedFresh.json()).resolves.toEqual({
      error: unreportedChangeMessage('add-auth'),
      code: 'absent',
    })
    expect(children).toHaveLength(3)
  })

  it('joins a save-and-delete batch into one CLI read and refuses last-confirmed membership', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', {
      proposal: '# Proposal\n\nSaved known text.\n',
      tasks: '- [x] one\n- [ ] two\n',
    })
    const harness = routeHarness(
      new Map([
        ['s1', cwd],
        ['s2', cwd],
      ]),
    )
    const children = spawnQueue()
    const warm = harness.request(CHANGES_ROUTE, '?session=s1&active=1')
    expect(children).toHaveLength(1)
    complete(
      children[0] as FakeChild,
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 1, totalTasks: 2, status: 'in-progress' },
      ]),
    )
    await (await warm).json()

    // One batch saved two files and deleted a known delta. The absent part must
    // not authorize a preview from last-confirmed membership; the detail and
    // the list must still share one post-write CLI read through the same token.
    const token = encodeURIComponent('aabbccddeeff0011@v2\n1122334455667788@absent:v1')
    const detail = harness.request(
      CHANGE_DETAIL_ROUTE,
      `?session=s2&name=add-auth&fast=1&artifact=proposal&fresh=1&version=0&observe=${token}`,
    )
    expect(children).toHaveLength(2)
    const list = harness.request(
      CHANGES_ROUTE,
      `?session=s1&active=1&fresh=1&version=0&observe=${token}`,
    )
    expect(children).toHaveLength(2)
    complete(children[1] as FakeChild, 0, listOutput(cwd, []))
    const refused = await detail
    expect(refused.status).toBe(400)
    await expect(refused.json()).resolves.toEqual({
      error: unreportedChangeMessage('add-auth'),
      code: 'absent',
    })
    expect((await (await list).json()) as { changes: unknown[] }).toMatchObject({ changes: [] })
    expect(children).toHaveLength(2)
  })

  it('does not reuse an older active confirmation after a newer all-changes list excludes the name', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', {
      proposal: '# Proposal\n\nSaved known text.\n',
      tasks: '- [x] one\n- [ ] two\n',
    })
    const harness = routeHarness(
      new Map([
        ['s1', cwd],
        ['s2', cwd],
      ]),
    )
    const children = spawnQueue()
    const warm = harness.request(CHANGES_ROUTE, '?session=s1&active=1')
    expect(children).toHaveLength(1)
    complete(
      children[0] as FakeChild,
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 1, totalTasks: 2, status: 'in-progress' },
      ]),
    )
    await (await warm).json()

    // A fresh all-changes list confirms no active change exists. That negative
    // confirmation is newer than the active-only list above.
    const archive = harness.request(CHANGES_ROUTE, '?session=s1&archive=1&fresh=1')
    expect(children).toHaveLength(3)
    complete(children[1] as FakeChild, 0, listOutput(cwd, []))
    complete(children[2] as FakeChild, 0, specsOutput(cwd, []))
    expect((await archive).status).toBe(200)

    // A save preview must not read files on the strength of the older active
    // confirmation; the newer negative membership refuses it immediately.
    const token = encodeURIComponent('aabbccddeeff0011@v2')
    const preview = harness.request(
      CHANGE_DETAIL_ROUTE,
      `?session=s2&name=add-auth&fast=1&artifact=proposal&fresh=1&version=0&observe=${token}`,
    )
    expect(children).toHaveLength(3)
    const refused = await preview
    expect(refused.status).toBe(400)
    await expect(refused.json()).resolves.toEqual({
      error: unreportedChangeMessage('add-auth'),
      code: 'absent',
    })
  })

  it('re-runs a delayed save preview after its workspace state was evicted', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', { proposal: '# Proposal\n', tasks: '- [x] one\n' })
    const others = Array.from({ length: 32 }, () => workspace())
    const sessions = new Map<string, string>([['s1', cwd]])
    for (const [index, directory] of others.entries())
      sessions.set(`s${String(index + 2)}`, directory)
    const harness = routeHarness(sessions)
    const children = spawnQueue()
    const warm = harness.request(CHANGES_ROUTE, '?session=s1&active=1')
    expect(children).toHaveLength(1)
    complete(
      children[0] as FakeChild,
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 1, totalTasks: 2, status: 'in-progress' },
      ]),
    )
    await (await warm).json()

    // A save preview is held waiting for the active list at version 1.
    const token = encodeURIComponent('aabbccddeeff0011@v2')
    const preview = harness.request(
      CHANGE_DETAIL_ROUTE,
      `?session=s1&name=add-auth&part=progress&fresh=1&version=0&observe=${token}`,
    )
    expect(children).toHaveLength(2)
    // Touch 32 other workspaces to evict this workspace state (the LRU limit).
    for (const [index, directory] of others.entries()) {
      const request = harness.request(CHANGES_ROUTE, `?session=s${String(index + 2)}&active=1`)
      expect(children).toHaveLength(3 + index)
      complete(children[2 + index] as FakeChild, 0, listOutput(directory, []))
      expect((await request).status).toBe(200)
    }
    // The new state confirms an empty active list at numeric version 1 again.
    const empty = harness.request(CHANGES_ROUTE, '?session=s1&active=1&fresh=1')
    expect(children).toHaveLength(35)
    complete(children[34] as FakeChild, 0, listOutput(cwd, []))
    expect(((await (await empty).json()) as { changes: unknown[] }).changes).toEqual([])

    // The old preview completes with the pre-eviction row. It must notice the
    // state instance changed and re-confirm instead of returning stale data.
    complete(
      children[1] as FakeChild,
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 1, totalTasks: 2, status: 'in-progress' },
      ]),
    )
    for (let tick = 0; tick < 10; tick += 1) await Promise.resolve()
    expect(children).toHaveLength(35)
    const refused = await preview
    expect(refused.status).toBe(400)
    await expect(refused.json()).resolves.toEqual({
      error: unreportedChangeMessage('add-auth'),
      code: 'absent',
    })
  })

  it('advances for a new file version in a batch token and ignores a later duplicate of it', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', {
      proposal: '# Proposal\n\nSaved known text.\n',
      tasks: '- [x] one\n- [ ] two\n',
    })
    const harness = routeHarness(new Map([['s1', cwd]]))
    const children = spawnQueue()
    const warm = harness.request(CHANGES_ROUTE, '?session=s1&active=1')
    expect(children).toHaveLength(1)
    complete(
      children[0] as FakeChild,
      0,
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: 1, totalTasks: 2, status: 'in-progress' },
      ]),
    )
    await (await warm).json()
    expect(
      (
        await harness.request(
          CHANGE_DETAIL_ROUTE,
          '?session=s1&name=add-auth&fast=1&artifact=proposal',
        )
      ).status,
    ).toBe(200)
    expect(
      (await harness.request(CHANGE_DETAIL_ROUTE, '?session=s1&name=add-auth&part=bodies')).status,
    ).toBe(200)

    // A fresh all-changes read confirms the active change is gone.
    const totals = harness.request(CHANGES_ROUTE, '?session=s1&totals=1&segment=archive')
    expect(children).toHaveLength(2)
    complete(children[1] as FakeChild, 0, listOutput(cwd, []))
    expect(
      ((await (await totals).json()) as { counts: { archived: number } }).counts.archived,
    ).toBe(0)

    // Neither the earlier retained active list nor the cached header/bodies may
    // answer ordinary reads after that newer negative confirmation.
    for (const query of [
      '?session=s1&name=add-auth&fast=1&artifact=proposal',
      '?session=s1&name=add-auth&part=bodies',
    ]) {
      const refused = await harness.request(CHANGE_DETAIL_ROUTE, query)
      expect(refused.status).toBe(400)
      await expect(refused.json()).resolves.toEqual({
        error: unreportedChangeMessage('add-auth'),
        code: 'absent',
      })
    }
    expect(children).toHaveLength(2)
  })

  it('advances for a new file version in a batch token and ignores a later duplicate of it', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', {
      proposal: '# Why\n\nActive.\n',
      tasks: '- [ ] one\n- [ ] two\n',
    })
    const harness = routeHarness(
      new Map([
        ['s1', cwd],
        ['s2', cwd],
      ]),
    )
    const children = spawnQueue()
    const rowsJson = (completed: number): string =>
      listOutput(cwd, [
        { name: 'add-auth', completedTasks: completed, totalTasks: 2, status: 'in-progress' },
      ])
    const tokenA = 'openspec/changes/add-auth/proposal.md@v2'
    const tokenB = 'openspec/changes/add-auth/tasks.md@v2'
    const saveA = harness.request(
      CHANGES_ROUTE,
      `?session=s1&active=1&fresh=1&observe=${encodeURIComponent(tokenA)}`,
    )
    expect(children).toHaveLength(1)
    // The second session reports A+B while A's CLI read is still pending. B is
    // a new file version that read cannot cover, so it advances to version 2.
    const batch = harness.request(
      CHANGES_ROUTE,
      `?session=s2&active=1&fresh=1&observe=${encodeURIComponent(`${tokenA}\n${tokenB}`)}`,
    )
    expect(children).toHaveLength(2)
    // A later standalone B notification is now a duplicate of the applied batch.
    const saveB = harness.request(
      CHANGES_ROUTE,
      `?session=s2&active=1&fresh=1&observe=${encodeURIComponent(tokenB)}`,
    )
    expect(children).toHaveLength(2)
    complete(children[1] as FakeChild, 0, rowsJson(2))
    complete(children[0] as FakeChild, 0, rowsJson(1))
    for (const pending of [saveA, batch, saveB]) {
      const response = await pending
      const body = (await response.json()) as {
        version: number
        changes: Array<{ completedTasks: number }>
      }
      expect(body.version).toBe(2)
      expect(body.changes[0]?.completedTasks).toBe(2)
    }
    expect(
      spawnedCommands().filter((command) => command[0] === 'list' && command[1] === '--json'),
    ).toHaveLength(2)
  })
})

describe('section1 forced-read recovery', () => {
  it('uses one CLI list for a cold forced detail read', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', {
      proposal: '# Proposal\n\n## Why\n\nCold forced text.\n',
      tasks: '- [ ] one\n',
    })
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--json') {
        return {
          stdout: listOutput(cwd, [
            { name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
          ]),
        }
      }
      return undefined
    })
    const listJsonCalls = (): number =>
      spawnedCommands().filter((command) => command[0] === 'list' && command[1] === '--json').length
    const fastHarness = routeHarness(new Map([['s1', cwd]]))
    const fast = await fastHarness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&fast=1&artifact=proposal&fresh=1',
    )
    expect(fast.status).toBe(200)
    expect(listJsonCalls()).toBe(1)
    const bodiesAfter = await fastHarness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&part=bodies',
    )
    expect(bodiesAfter.status).toBe(200)
    const commitAfter = await fastHarness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&part=commit',
    )
    expect(commitAfter.status).toBe(200)
    expect(listJsonCalls()).toBe(1)
    spawnMock.mockClear()
    const bodiesHarness = routeHarness(new Map([['s1', cwd]]))
    const bodies = await bodiesHarness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&part=bodies&fresh=1',
    )
    expect(bodies.status).toBe(200)
    expect(listJsonCalls()).toBe(1)
  })

  it('recovers forced fast and bodies reads after a refused empty CLI result', async () => {
    const cwd = workspace()
    writeChange(cwd, 'add-auth', {
      proposal: '# Proposal\n\n## Why\n\nRestored known text.\n',
      tasks: '- [ ] one\n',
    })
    let active = false
    autoCli((args) => {
      const command = commandOf(args)
      if (command[0] === 'list' && command[1] === '--json') {
        return {
          stdout: listOutput(
            cwd,
            active
              ? [{ name: 'add-auth', completedTasks: 0, totalTasks: 1, status: 'in-progress' }]
              : [],
          ),
        }
      }
      return undefined
    })
    const listJsonCalls = (): number =>
      spawnedCommands().filter((command) => command[0] === 'list' && command[1] === '--json').length
    const harness = routeHarness(new Map([['s1', cwd]]))
    const refusedFast = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&fast=1&artifact=proposal&fresh=1',
    )
    expect(refusedFast.status).toBe(400)
    expect(listJsonCalls()).toBe(1)
    active = true
    const restoredFast = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&fast=1&artifact=proposal&fresh=1',
    )
    expect(restoredFast.status).toBe(200)
    const restoredFastBody = (await restoredFast.json()) as {
      change: { artifacts: { proposal: string | null } }
    }
    expect(restoredFastBody.change.artifacts.proposal).toContain('Restored known text.')
    expect(listJsonCalls()).toBe(2)

    active = false
    const refusedBodies = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&part=bodies&fresh=1',
    )
    expect(refusedBodies.status).toBe(400)
    expect(listJsonCalls()).toBe(3)
    active = true
    const restoredBodies = await harness.request(
      CHANGE_DETAIL_ROUTE,
      '?session=s1&name=add-auth&part=bodies&fresh=1',
    )
    expect(restoredBodies.status).toBe(200)
    const restoredBodiesBody = (await restoredBodies.json()) as {
      bodies: { artifacts: { proposal: string | null } }
    }
    expect(restoredBodiesBody.bodies.artifacts.proposal).toContain('Restored known text.')
    expect(listJsonCalls()).toBe(4)
  })

  it('treats separate disappearance versions as new observations and exact repeats as duplicates', () => {
    const cwd = workspace()
    const reads = new WorkspaceReads()
    const afterV1 = 'openspec/changes/add-auth/tasks.md@absent:v1'
    const presentV2 = 'openspec/changes/add-auth/tasks.md@v2'
    const afterV2 = 'openspec/changes/add-auth/tasks.md@absent:v2'
    expect(reads.applyObservation(cwd, afterV1)).toBe(true)
    expect(reads.applyObservation(cwd, afterV1)).toBe(false)
    expect(reads.applyObservation(cwd, presentV2)).toBe(true)
    expect(reads.applyObservation(cwd, afterV2)).toBe(true)
    expect(reads.applyObservation(cwd, afterV2)).toBe(false)
  })
})
