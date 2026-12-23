import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import {
  approvedReleaseOutputs,
  parseStatus,
  prepareReleaseTree,
  releaseOutputProblems,
} from '../src/host/release-tree.ts'

const HEAD = 'b2'.repeat(20)
const OTHER = 'c3'.repeat(20)
const TREE = 'e5'.repeat(20)
const PROJECT_ROOT = join(fileURLToPath(new URL('..', import.meta.url)), '..', '..')

interface RecordedCall {
  readonly command: string
  readonly args: readonly string[]
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
}

class Stub implements CommandRunner {
  readonly calls: RecordedCall[] = []

  constructor(
    private readonly handle: (command: string, args: readonly string[]) => CommandResult,
  ) {}

  run(
    command: string,
    args: readonly string[],
    options?: { readonly signal?: AbortSignal; readonly timeoutMs?: number },
  ): Promise<CommandResult> {
    this.calls.push({
      command,
      args: [...args],
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
      ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    })
    if (options?.signal?.aborted === true) return Promise.resolve(failed('command aborted'))
    return Promise.resolve(this.handle(command, args))
  }
}

function ok(stdout = ''): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

function failed(stderr = 'stub failure'): CommandResult {
  return { exitCode: 1, stdout: '', stderr }
}

function statusOf(entries: ReadonlyArray<readonly [string, string]>): string {
  return entries.map(([status, path]) => `${status} ${path}\u0000`).join('')
}

const DEFAULT_STATUS: ReadonlyArray<readonly [string, string]> = [
  [' M', 'package.json'],
  [' M', 'pnpm-lock.yaml'],
  [' M', 'packages/plugin-x/package.json'],
  [' M', 'packages/setup/package.json'],
  [' M', 'packages/setup/node_modules/@dsh-studio/plugin-x/package.json'],
  ['??', 'docs/release-notes/v6.1.1.md'],
]

const BASE_LOCKFILE =
  "lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      '@dsh-studio/plugin-x':\n        specifier: 6.1.0\n        version: link:packages/plugin-x\n"

const cleanups: Array<() => Promise<void>> = []
let fixtureRoot = ''

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-release-tree-'))
  fixtureRoot = root
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

async function writeManifest(
  root: string,
  path: string,
  version: string,
  description?: string,
  name = path,
): Promise<void> {
  const file = join(root, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(
    file,
    `${JSON.stringify({ name, version, ...(description === undefined ? {} : { description }) }, null, 2)}\n`,
    'utf8',
  )
}

async function workspace(
  input: {
    readonly pluginVersion?: string
    readonly nodeModules?: boolean
    readonly description?: string
  } = {},
): Promise<string> {
  const root = await tempRoot()
  await writeManifest(root, 'package.json', '6.1.1', input.description)
  await writeManifest(
    root,
    'packages/plugin-x/package.json',
    input.pluginVersion ?? '6.1.1',
    undefined,
    '@dsh-studio/plugin-x',
  )
  await mkdir(join(root, 'packages', 'plugin-x', 'src', 'host'), { recursive: true })
  await writeFile(
    join(root, 'packages', 'plugin-x', 'src', 'host', 'index.ts'),
    'export {}\n',
    'utf8',
  )
  await writeManifest(root, 'packages/setup/package.json', '6.1.1')
  await writeManifest(
    root,
    'packages/setup/node_modules/@dsh-studio/plugin-x/package.json',
    input.pluginVersion ?? '6.1.1',
    undefined,
    '@dsh-studio/plugin-x',
  )
  await writeFile(join(root, 'pnpm-lock.yaml'), BASE_LOCKFILE.replace('6.1.0', '6.1.1'), 'utf8')
  if (input.nodeModules !== false) await mkdir(join(root, 'node_modules'), { recursive: true })
  return root
}

async function dependencyWorkspace(): Promise<string> {
  const root = await tempRoot()
  await writeManifest(root, 'package.json', '6.1.1')
  await mkdir(join(root, 'packages', 'plugin-x', 'src', 'host'), { recursive: true })
  await writeFile(
    join(root, 'packages', 'plugin-x', 'package.json'),
    `${JSON.stringify(
      {
        name: '@dsh-studio/plugin-x',
        version: '6.1.1',
        dependencies: { yaml: '2.9.1' },
        dsh: { bundle: { patch: './cordis.patch.yml' } },
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
  await writeFile(
    join(root, 'packages', 'plugin-x', 'src', 'host', 'index.ts'),
    'export {}\n',
    'utf8',
  )
  await writeManifest(root, 'packages/setup/package.json', '6.1.1')
  await writeFile(join(root, 'pnpm-lock.yaml'), BASE_LOCKFILE.replace('6.1.0', '6.1.1'), 'utf8')
  const sourceDir = join(root, 'node_modules', 'yaml')
  await mkdir(join(sourceDir, 'dist'), { recursive: true })
  const sourceManifest = `${JSON.stringify({ name: 'yaml', version: '2.9.1' }, null, 2)}\n`
  await writeFile(join(sourceDir, 'package.json'), sourceManifest, 'utf8')
  await writeFile(join(sourceDir, 'dist', 'index.js'), 'export const yaml = true\n', 'utf8')
  const vendorDir = join(root, 'packages', 'setup', 'node_modules', 'yaml')
  await mkdir(join(vendorDir, 'dist'), { recursive: true })
  await writeFile(join(vendorDir, 'package.json'), sourceManifest, 'utf8')
  await writeFile(join(vendorDir, 'dist', 'index.js'), 'export const yaml = true\n', 'utf8')
  return root
}

async function hindsightWorkspace(): Promise<{ readonly root: string; readonly version: string }> {
  const root = await tempRoot()
  const source = join(PROJECT_ROOT, 'packages', 'plugin-hindsight')
  const manifest = await readFile(join(source, 'package.json'), 'utf8')
  const parsed = JSON.parse(manifest) as { readonly version?: unknown }
  if (typeof parsed.version !== 'string') throw new Error('plugin-hindsight has no version')
  const version = parsed.version
  await writeManifest(root, 'package.json', version)
  await writeManifest(root, 'packages/setup/package.json', version)
  const target = join(root, 'packages', 'plugin-hindsight')
  await mkdir(target, { recursive: true })
  await writeFile(join(target, 'package.json'), manifest, 'utf8')
  await cp(join(source, 'src', 'host'), join(target, 'src', 'host'), { recursive: true })
  await mkdir(join(root, 'node_modules'), { recursive: true })
  return { root, version }
}

interface TreeScenario {
  readonly head?: string
  readonly clean?: string
  readonly prepare?: CommandResult
  readonly status?: string
  readonly baseDescription?: string
  readonly headManifests?: Readonly<Record<string, Record<string, unknown>>>
  readonly baseLockfile?: string
  readonly missingHeadPaths?: readonly string[]
  readonly failingHeadPaths?: readonly string[]
}

function treeFixture(input: TreeScenario = {}): { git: Stub; runner: Stub } {
  const git = new Stub((command, args) => {
    if (command !== 'git') return failed(`unexpected command ${command}`)
    if (args[0] === 'rev-parse') return ok(`${input.head ?? HEAD}\n`)
    if (args[0] === 'status') {
      return args.includes('-z')
        ? ok(input.status ?? statusOf(DEFAULT_STATUS))
        : ok(input.clean ?? '')
    }
    if (args[0] === 'ls-tree') {
      const paths = ['package.json']
      try {
        for (const entry of readdirSync(join(fixtureRoot, 'packages'), { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          const path = `packages/${entry.name}/package.json`
          if (input.missingHeadPaths?.includes(path) === true) continue
          if (existsSync(join(fixtureRoot, ...path.split('/')))) paths.push(path)
        }
      } catch {
        // A workspace without packages still has its root manifest.
      }
      return ok(`${paths.join('\0')}\0`)
    }
    if (args[0] === 'show' && (args[1] ?? '').startsWith(`${TREE}:`)) {
      const path = (args[1] ?? '').slice(TREE.length + 1)
      try {
        return ok(readFileSync(join(fixtureRoot, ...path.split('/')), 'utf8'))
      } catch {
        return failed('missing')
      }
    }
    if (args[0] === 'show') {
      const spec = args[1] ?? ''
      const path = spec.slice(spec.indexOf(':') + 1)
      if (input.missingHeadPaths?.includes(path) === true) return failed('missing')
      if (input.failingHeadPaths?.includes(path) === true) return failed('unreadable')
      if (input.headManifests?.[path] !== undefined) {
        return ok(`${JSON.stringify(input.headManifests[path], null, 2)}\n`)
      }
      if (path === 'packages/setup/node_modules/@dsh-studio/plugin-x/package.json') {
        return ok(
          `${JSON.stringify({ name: '@dsh-studio/plugin-x', version: '6.1.0' }, null, 2)}\n`,
        )
      }
      if (path === 'pnpm-lock.yaml') return ok(input.baseLockfile ?? BASE_LOCKFILE)
      if (/^(?:package\.json|packages\/[^/]+\/package\.json)$/u.test(path)) {
        const name = path === 'packages/plugin-x/package.json' ? '@dsh-studio/plugin-x' : path
        const manifest: Record<string, unknown> = { name, version: '6.1.0' }
        if (path === 'package.json' && input.baseDescription !== undefined) {
          manifest.description = input.baseDescription
        }
        return ok(`${JSON.stringify(manifest, null, 2)}\n`)
      }
      return failed('missing')
    }
    if (args[0] === 'read-tree') return ok()
    if (args[0] === 'add') return ok()
    if (args[0] === 'write-tree') return ok(`${TREE}\n`)
    return failed(`unexpected git ${args[0] ?? ''}`)
  })
  const runner = new Stub((command, args) => {
    if (command !== process.execPath) {
      if (args.some((arg) => arg.includes('install'))) return ok()
      return failed(`unexpected command ${command}`)
    }
    return input.prepare ?? ok()
  })
  return { git, runner }
}

function dependencyTreeFixture(input: TreeScenario = {}): { git: Stub; runner: Stub } {
  return treeFixture({
    ...input,
    headManifests: {
      'packages/plugin-x/package.json': {
        name: '@dsh-studio/plugin-x',
        version: '6.1.0',
        dependencies: { yaml: '2.9.1' },
        dsh: { bundle: { patch: './cordis.patch.yml' } },
      },
      ...input.headManifests,
    },
  })
}

const NOTES = '# dsh-studio 6.1.1\n\nA patch release.\n'

describe('prepared release tree', () => {
  it('prepares the pinned checkout with one version and the tracked notes', async () => {
    const root = await workspace()
    const fixture = treeFixture()
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(true)
    expect(tree.notesPath).toBe('docs/release-notes/v6.1.1.md')
    expect(tree.unexpected).toEqual([])
    expect(tree.owned['pnpm-lock.yaml']).toBeDefined()
    expect(
      tree.owned['packages/setup/node_modules/@dsh-studio/plugin-x/package.json'],
    ).toBeDefined()
    expect(await readFile(tree.notesFile, 'utf8')).toBe(NOTES)
    expect(fixture.runner.calls[0]?.args).toEqual([
      join(root, 'scripts', 'release-prepare.ts'),
      '--version',
      '6.1.1',
    ])
  })

  it('passes the planner-confirmed baseline to release:prepare', async () => {
    const root = await workspace()
    const fixture = treeFixture()
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      baselineTag: 'v6.1.0',
      notes: NOTES,
    })
    expect(tree.ok).toBe(true)
    expect(fixture.runner.calls[0]?.args).toEqual([
      join(root, 'scripts', 'release-prepare.ts'),
      '--version',
      '6.1.1',
      '--from',
      'v6.1.0',
    ])
  })

  it('refuses a non-stable baseline tag before running release:prepare', async () => {
    const root = await workspace()
    const fixture = treeFixture()
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      baselineTag: '6.1.0',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('stable release tag')
    expect(fixture.runner.calls).toEqual([])
  })

  it('refuses a checkout that is not at the planned head', async () => {
    const root = await workspace()
    const fixture = treeFixture({ head: OTHER })
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('planned release head')
    expect(fixture.runner.calls).toEqual([])
    expect(existsSync(join(root, 'docs/release-notes/v6.1.1.md'))).toBe(false)
  })

  it('refuses a checkout with uncommitted changes', async () => {
    const root = await workspace()
    const fixture = treeFixture({ clean: ' M scripts/release-window.ts\n' })
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('clean checkout')
    expect(fixture.runner.calls).toEqual([])
  })

  it('refuses a failed release:prepare without leaving notes behind', async () => {
    const root = await workspace()
    const fixture = treeFixture({ prepare: failed('the inventory is stale') })
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('release:prepare failed: the inventory is stale')
    expect(existsSync(join(root, 'docs/release-notes/v6.1.1.md'))).toBe(false)
  })

  it('captures confirmed own changes for cleanup when preparation is cancelled', async () => {
    const root = await workspace()
    const fixture = treeFixture()
    const controller = new AbortController()
    const runner: CommandRunner = {
      run() {
        controller.abort()
        return Promise.resolve(failed('preparation cancelled'))
      },
    }
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
      signal: controller.signal,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('release:prepare failed: preparation cancelled')
    expect(tree.owned['package.json']).toBeDefined()
    expect(tree.owned['pnpm-lock.yaml']).toBeDefined()
    expect(tree.owned['packages/plugin-x/package.json']).toBeDefined()
    expect(tree.owned['packages/setup/package.json']).toBeDefined()
    expect(tree.owned['docs/release-notes/v6.1.1.md']).toBeUndefined()
    const statusCall = fixture.git.calls.find(
      (call) => call.args[0] === 'status' && call.args.includes('-z'),
    )
    expect(statusCall?.signal).toBeUndefined()
    expect(statusCall?.timeoutMs).toBeTypeOf('number')
  })

  it('refuses a tree whose package versions disagree', async () => {
    const root = await workspace({ pluginVersion: '6.1.0' })
    const fixture = treeFixture()
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('packages/plugin-x/package.json is 6.1.0')
  })

  it.each([
    ['a tracked source change', [[' M', 'scripts/release-window.ts']] as const],
    ['an untracked workspace file', [['??', '.dsh/backlog.json']] as const],
  ])('refuses %s outside the approved output set', async (_label, extra) => {
    const root = await workspace()
    const fixture = treeFixture({ status: statusOf([...DEFAULT_STATUS, ...extra]) })
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.unexpected).toContain(extra[0]?.[1])
    expect(tree.reason).toContain('outside the approved release output set')
  })

  it('refuses a deleted approved output', async () => {
    const root = await workspace()
    const fixture = treeFixture({
      status: statusOf([
        [' D', 'package.json'],
        ['??', 'docs/release-notes/v6.1.1.md'],
      ]),
    })
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('would remove a release output')
  })

  it('refuses a tree with no package version change', async () => {
    const root = await workspace()
    const fixture = treeFixture({ status: statusOf([['??', 'docs/release-notes/v6.1.1.md']]) })
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('changed no package version')
  })

  it('refuses a tree without its notes file', async () => {
    const root = await workspace()
    const fixture = treeFixture({
      status: statusOf(DEFAULT_STATUS.filter(([, path]) => !path.startsWith('docs/'))),
    })
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('does not carry its release notes file')
  })

  it('rejects a version that is not stable', async () => {
    const root = await workspace()
    const fixture = treeFixture()
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1-rc.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('stable X.Y.Z')
    expect(fixture.git.calls).toEqual([])
  })

  it('refuses empty release notes', async () => {
    const root = await workspace()
    const fixture = treeFixture()
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: '  \n',
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('release notes are empty')
    expect(fixture.git.calls).toEqual([])
  })

  it('installs the frozen lockfile dependencies in a fresh automation clone before release:prepare', async () => {
    const root = await workspace({ nodeModules: false })
    const fixture = treeFixture()
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(true)
    const installIndex = fixture.runner.calls.findIndex((call) =>
      call.args.some((arg) => arg.includes('install')),
    )
    const prepareIndex = fixture.runner.calls.findIndex((call) =>
      call.args.includes(join(root, 'scripts', 'release-prepare.ts')),
    )
    expect(installIndex).toBeGreaterThanOrEqual(0)
    expect(prepareIndex).toBeGreaterThan(installIndex)
    expect(fixture.runner.calls[installIndex]?.args.join(' ')).toContain('--frozen-lockfile')
  })

  it.each([
    ['packages/plugin-x/lib/debug.log', 'not a release output'],
    ['packages/plugin-x/lib/debug.js', 'not a TypeScript build output'],
    ['packages/plugin-x/lib/index.js.map', 'not a generated source map'],
  ])('refuses %s (%s) inside lib', async (path) => {
    const root = await workspace()
    const fixture = treeFixture({
      status: statusOf([...DEFAULT_STATUS, ['??', path]]),
    })
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.unexpected).toContain(path)
    expect(tree.reason).toContain('outside the approved release output set')
    expect(
      approvedReleaseOutputs('6.1.1', root)('packages/plugin-codex-subagent/lib/index.js'),
    ).toBe(false)
  })

  it('rejects unrelated manifest field changes even when the version is correct', async () => {
    const root = await workspace({
      description: 'unexpected manifest edit',
      nodeModules: true,
    })
    const fixture = treeFixture({ baseDescription: 'original description' })
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('beyond its version and workspace dependency references')
  })

  it('does not claim foreign lockfile or generated setup patch edits on failed preparation', async () => {
    const root = await workspace()
    const foreignLockfile = `${BASE_LOCKFILE.replace('6.1.0', '6.1.1')}# foreign lockfile edit\n`
    const foreignPatch = '# generated setup patch\n# foreign edit\n'
    await writeFile(join(root, 'pnpm-lock.yaml'), foreignLockfile, 'utf8')
    await mkdir(join(root, 'packages', 'setup'), { recursive: true })
    await writeFile(join(root, 'packages', 'setup', 'cordis.patch.yml'), foreignPatch, 'utf8')
    const fixture = treeFixture({
      prepare: failed('prepare refused after foreign edits'),
      status: statusOf([
        [' M', 'package.json'],
        [' M', 'packages/setup/package.json'],
        [' M', 'pnpm-lock.yaml'],
        [' M', 'packages/setup/cordis.patch.yml'],
      ]),
    })
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('release:prepare failed')
    expect(tree.owned['package.json']).toBeDefined()
    expect(tree.owned['packages/setup/package.json']).toBeDefined()
    expect(tree.owned['pnpm-lock.yaml']).toBeUndefined()
    expect(tree.owned['packages/setup/cordis.patch.yml']).toBeUndefined()
  })

  it.each([
    ['pnpm-lock.yaml', `${BASE_LOCKFILE.replace('6.1.0', '6.1.1')}# foreign edit\n`],
    ['packages/setup/cordis.patch.yml', '# generated setup patch\n# foreign edit\n'],
  ])('refuses unproven generated output %s and keeps it out of owned', async (path, content) => {
    const root = await workspace()
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content, 'utf8')
    const fixture = treeFixture({
      status: statusOf([...DEFAULT_STATUS, [' M', path]]),
    })
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain(path)
    expect(tree.reason).toContain("not confirmed as this preparation's own")
    expect(tree.owned[path]).toBeUndefined()
  })

  it('does not own a foreign workspace manifest or external dependency bumps after failed preparation', async () => {
    const version = '7.10.1'
    const baseRoot = {
      name: 'dsh-studio',
      version: '7.8.5',
      devDependencies: { semver: '7.8.5' },
    }
    const baseLockfile = [
      "lockfileVersion: '9.0'",
      '',
      'importers:',
      '',
      '  .:',
      '    devDependencies:',
      '      semver:',
      '        specifier: 7.8.5',
      '        version: 7.8.5',
      "      '@dsh-studio/plugin-x':",
      '        specifier: 7.8.5',
      '        version: link:packages/plugin-x',
      '',
    ].join('\n')
    const root = await workspace()
    const rootManifestFile = join(root, 'package.json')
    const lockfileFile = join(root, 'pnpm-lock.yaml')
    await writeFile(rootManifestFile, `${JSON.stringify(baseRoot, null, 2)}\n`, 'utf8')
    await writeFile(lockfileFile, baseLockfile, 'utf8')
    const foreignPath = 'packages/semver/package.json'
    const foreignFile = join(root, ...foreignPath.split('/'))
    const foreign = `${JSON.stringify({ name: 'semver', version }, null, 2)}\n`
    const partialRoot = { ...baseRoot, version, devDependencies: { semver: version } }
    const partialLockfile = baseLockfile.replaceAll('specifier: 7.8.5', `specifier: ${version}`)
    const fixture = treeFixture({
      headManifests: { 'package.json': baseRoot },
      baseLockfile,
      missingHeadPaths: [foreignPath],
      status: statusOf([
        [' M', 'package.json'],
        [' M', 'pnpm-lock.yaml'],
        ['??', foreignPath],
      ]),
      prepare: failed('prepare refused after foreign edits'),
    })
    const runner: CommandRunner = {
      async run(command, args) {
        await writeFile(rootManifestFile, `${JSON.stringify(partialRoot, null, 2)}\n`, 'utf8')
        await writeFile(lockfileFile, partialLockfile, 'utf8')
        await mkdir(dirname(foreignFile), { recursive: true })
        await writeFile(foreignFile, foreign, 'utf8')
        return fixture.runner.run(command, args)
      },
    }
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner,
      head: HEAD,
      version,
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('release:prepare failed')
    expect(tree.owned['package.json']).toBeUndefined()
    expect(tree.owned['pnpm-lock.yaml']).toBeUndefined()
    expect(tree.owned[foreignPath]).toBeUndefined()
    expect(await readFile(rootManifestFile, 'utf8')).toBe(
      `${JSON.stringify(partialRoot, null, 2)}\n`,
    )
    expect(await readFile(lockfileFile, 'utf8')).toBe(partialLockfile)
    expect(await readFile(foreignFile, 'utf8')).toBe(foreign)
  })

  it('aborts before preparation when a tracked package manifest at H cannot be read', async () => {
    const root = await workspace()
    const foreignPath = 'packages/plugin-backlog/package.json'
    await writeManifest(root, foreignPath, '6.1.1', undefined, '@dsh-studio/plugin-backlog')
    const headRoot = {
      name: 'dsh-studio',
      version: '6.1.0',
      dependencies: { '@dsh-studio/plugin-backlog': '6.1.0' },
    }
    const foreignRoot = `${JSON.stringify({ ...headRoot, version: '6.1.1' }, null, 2)}\n`
    const rootManifestFile = join(root, 'package.json')
    await writeFile(rootManifestFile, foreignRoot, 'utf8')
    const fixture = treeFixture({
      headManifests: {
        'package.json': headRoot,
        'packages/plugin-backlog/package.json': {
          name: '@dsh-studio/plugin-backlog',
          version: '6.1.0',
        },
      },
      failingHeadPaths: [foreignPath],
      status: statusOf([
        [' M', 'package.json'],
        [' M', 'packages/plugin-x/package.json'],
        [' M', 'packages/plugin-backlog/package.json'],
        [' M', 'packages/setup/package.json'],
        ['??', 'docs/release-notes/v6.1.1.md'],
      ]),
    })
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain(foreignPath)
    expect(tree.reason).toContain('could not be read')
    expect(fixture.runner.calls).toEqual([])
    expect(tree.owned).toEqual({})
    expect(
      fixture.git.calls.some((call) => call.args[0] === 'status' && call.args.includes('-z')),
    ).toBe(false)
    expect(fixture.git.calls.some((call) => call.args[0] === 'write-tree')).toBe(false)
    expect(await readFile(rootManifestFile, 'utf8')).toBe(foreignRoot)
    expect(existsSync(join(root, 'docs/release-notes/v6.1.1.md'))).toBe(false)
  })

  it('refuses plugin-hindsight declaration-source output before tree formation', async () => {
    const { root, version } = await hindsightWorkspace()
    const bogus = 'packages/plugin-hindsight/lib/hindsight.d.js'
    const fixture = treeFixture({
      status: statusOf([
        [' M', 'package.json'],
        [' M', 'pnpm-lock.yaml'],
        [' M', 'packages/plugin-hindsight/package.json'],
        [' M', 'packages/setup/package.json'],
        ['??', `docs/release-notes/v${version}.md`],
        ['??', bogus],
      ]),
    })
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version,
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.unexpected).toContain(bogus)
    expect(tree.reason).toContain('outside the approved release output set')
    expect(
      fixture.git.calls.some(
        (call) =>
          call.args[0] === 'read-tree' || call.args[0] === 'add' || call.args[0] === 'write-tree',
      ),
    ).toBe(false)
  })

  it('refuses and preserves a foreign notes draft created at the target path', async () => {
    const root = await workspace()
    const fixture = treeFixture()
    const notesPath = 'docs/release-notes/v6.1.1.md'
    const notesFile = join(root, ...notesPath.split('/'))
    const foreign = '# Foreign draft\n\nKeep this text.\n'
    const runner: CommandRunner = {
      async run(command, args) {
        await mkdir(dirname(notesFile), { recursive: true })
        await writeFile(notesFile, foreign, 'utf8')
        return fixture.runner.run(command, args)
      },
    }
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('already exists')
    expect(tree.owned[notesPath]).toBeUndefined()
    expect(await readFile(notesFile, 'utf8')).toBe(foreign)
    expect(fixture.git.calls.some((call) => call.args[0] === 'write-tree')).toBe(false)
  })

  it('refuses release notes whose bytes change before ownership is confirmed', async () => {
    const root = await workspace()
    const fixture = treeFixture()
    const notesPath = 'docs/release-notes/v6.1.1.md'
    const notesFile = join(root, ...notesPath.split('/'))
    const altered = '# Altered notes\n\nForeign content.\n'
    let alteredOnce = false
    const git: CommandRunner = {
      async run(command, args) {
        if (command === 'git' && args[0] === 'status' && args.includes('-z') && !alteredOnce) {
          alteredOnce = true
          await writeFile(notesFile, altered, 'utf8')
        }
        return fixture.git.run(command, args)
      },
    }
    const tree = await prepareReleaseTree({
      root,
      git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('does not match the canonical Host content')
    expect(tree.tree).toBeUndefined()
    expect(tree.owned[notesPath]).toBeUndefined()
    expect(await readFile(notesFile, 'utf8')).toBe(altered)
    expect(fixture.git.calls.some((call) => call.args[0] === 'write-tree')).toBe(false)
  })

  it('refuses notes replaced during index and tree formation and preserves the foreign text', async () => {
    const root = await workspace()
    const fixture = treeFixture()
    const notesPath = 'docs/release-notes/v6.1.1.md'
    const notesFile = join(root, ...notesPath.split('/'))
    const foreign = '# Foreign replacement\n\nKeep this text.\n'
    let replaced = false
    const git: CommandRunner = {
      async run(command, args) {
        if (command === 'git' && args[0] === 'read-tree' && !replaced) {
          replaced = true
          await writeFile(notesFile, foreign, 'utf8')
        }
        return fixture.git.run(command, args)
      },
    }
    const tree = await prepareReleaseTree({
      root,
      git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(replaced).toBe(true)
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('differs from the confirmed release content')
    expect(tree.reason).toContain(notesPath)
    expect(tree.tree).toBeUndefined()
    expect(await readFile(notesFile, 'utf8')).toBe(foreign)
    expect(fixture.git.calls.some((call) => call.args[0] === 'write-tree')).toBe(true)
  })

  it('rejects and preserves a foreign dependency file no installed package provides', async () => {
    const root = await dependencyWorkspace()
    const foreignPath = 'packages/setup/node_modules/yaml/debug.js'
    const foreignFile = join(root, ...foreignPath.split('/'))
    const foreign = 'throw new Error("foreign")\n'
    await writeFile(foreignFile, foreign, 'utf8')
    const fixture = dependencyTreeFixture({
      status: statusOf([
        [' M', 'package.json'],
        [' M', 'pnpm-lock.yaml'],
        [' M', 'packages/setup/package.json'],
        ['??', 'docs/release-notes/v6.1.1.md'],
        ['??', foreignPath],
      ]),
    })
    expect(approvedReleaseOutputs('6.1.1', root)(foreignPath)).toBe(false)
    expect(releaseOutputProblems([{ status: '??', path: foreignPath }], '6.1.1', root)).toEqual([
      `${foreignPath} (??) is outside the approved release output set`,
    ])
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.unexpected).toContain(foreignPath)
    expect(tree.owned[foreignPath]).toBeUndefined()
    expect(tree.tree).toBeUndefined()
    expect(await readFile(foreignFile, 'utf8')).toBe(foreign)
    expect(fixture.git.calls.some((call) => call.args[0] === 'write-tree')).toBe(false)
  })

  it('rejects and preserves a dependency output that differs from the installed package', async () => {
    const root = await dependencyWorkspace()
    const path = 'packages/setup/node_modules/yaml/dist/index.js'
    const file = join(root, ...path.split('/'))
    const foreign = 'export const foreign = true\n'
    await writeFile(file, foreign, 'utf8')
    const fixture = dependencyTreeFixture({
      status: statusOf([
        [' M', 'package.json'],
        [' M', 'packages/setup/package.json'],
        [' M', path],
        ['??', 'docs/release-notes/v6.1.1.md'],
      ]),
    })
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.reason).toContain('does not match the installed dependency content')
    expect(tree.owned[path]).toBeUndefined()
    expect(await readFile(file, 'utf8')).toBe(foreign)
  })

  it('accepts and owns generated dependency outputs matching the installed package', async () => {
    const root = await dependencyWorkspace()
    const path = 'packages/setup/node_modules/yaml/dist/index.js'
    const fixture = dependencyTreeFixture({
      status: statusOf([
        [' M', 'package.json'],
        [' M', 'pnpm-lock.yaml'],
        [' M', 'packages/setup/package.json'],
        [' M', path],
        ['??', 'docs/release-notes/v6.1.1.md'],
      ]),
    })
    expect(approvedReleaseOutputs('6.1.1', root)(path)).toBe(true)
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(true)
    expect(tree.unexpected).toEqual([])
    expect(tree.tree).toBe(TREE)
    expect(tree.owned[path]).toBeDefined()
  })

  it('refuses a foreign setup dependency file without expanding ownership from the modified setup manifest', async () => {
    const root = await dependencyWorkspace()
    const setupManifestFile = join(root, 'packages', 'setup', 'package.json')
    const setupManifest = JSON.parse(await readFile(setupManifestFile, 'utf8')) as Record<
      string,
      unknown
    >
    const modifiedSetup = {
      ...setupManifest,
      dependencies: { semver: '7.6.0' },
    }
    await writeFile(setupManifestFile, `${JSON.stringify(modifiedSetup, null, 2)}\n`, 'utf8')
    const semverManifest = `${JSON.stringify({ name: 'semver', version: '7.6.0' }, null, 2)}\n`
    const sourceDir = join(root, 'node_modules', 'semver')
    await mkdir(sourceDir, { recursive: true })
    await writeFile(join(sourceDir, 'package.json'), semverManifest, 'utf8')
    const foreignPath = 'packages/setup/node_modules/semver/package.json'
    const foreignFile = join(root, ...foreignPath.split('/'))
    await mkdir(dirname(foreignFile), { recursive: true })
    await writeFile(foreignFile, semverManifest, 'utf8')
    const fixture = dependencyTreeFixture({
      status: statusOf([
        [' M', 'package.json'],
        [' M', 'pnpm-lock.yaml'],
        [' M', 'packages/setup/package.json'],
        ['A ', foreignPath],
        ['??', 'docs/release-notes/v6.1.1.md'],
      ]),
    })
    expect(approvedReleaseOutputs('6.1.1', root)(foreignPath)).toBe(false)
    const tree = await prepareReleaseTree({
      root,
      git: fixture.git,
      runner: fixture.runner,
      head: HEAD,
      version: '6.1.1',
      notes: NOTES,
    })
    expect(tree.ok).toBe(false)
    expect(tree.unexpected).toContain(foreignPath)
    expect(tree.owned[foreignPath]).toBeUndefined()
    expect(tree.owned['packages/setup/package.json']).toBeUndefined()
    expect(tree.tree).toBeUndefined()
    expect(await readFile(foreignFile, 'utf8')).toBe(semverManifest)
    expect(
      JSON.parse(await readFile(setupManifestFile, 'utf8')) as Record<string, unknown>,
    ).toMatchObject({ dependencies: { semver: '7.6.0' } })
  })
})

describe('approved release outputs', () => {
  it('accepts the version manifests, generated bundles, and the intended notes only', async () => {
    const root = await workspace()
    const approved = approvedReleaseOutputs('6.1.1', root)
    expect(approved('package.json')).toBe(true)
    expect(approved('packages/plugin-x/package.json')).toBe(true)
    expect(approved('packages/plugin-x/cordis.patch.yml')).toBe(true)
    expect(approved('packages/plugin-x/lib/index.js')).toBe(true)
    expect(approved('packages/plugin-x/lib/index.d.ts')).toBe(true)
    expect(approved('packages/plugin-x/lib/debug.js')).toBe(false)
    expect(approved('packages/plugin-x/lib/index.js.map')).toBe(false)
    expect(approved('packages/setup/package.json')).toBe(true)
    expect(approved('packages/setup/node_modules/@dsh-studio/plugin-x/package.json')).toBe(true)
    expect(approved('packages/setup/node_modules/@dsh-studio/plugin-x/lib/debug.js')).toBe(false)
    expect(approved('docs/release-notes/v6.1.1.md')).toBe(true)
    expect(approved('docs/release-notes/v9.9.9.md')).toBe(false)
    expect(approved('packages/plugin-x/src/host/release.ts')).toBe(false)
    expect(approved('packages/setup/defaults.yml')).toBe(false)
    expect(approved('pnpm-lock.yaml')).toBe(true)
    expect(approved('scripts/release-window.ts')).toBe(false)
  })

  it('derives runtime dependency outputs from the installed dependency packages', () => {
    const approved = approvedReleaseOutputs('7.10.1', PROJECT_ROOT)
    expect(approved('packages/setup/node_modules/yaml/dist/index.js')).toBe(true)
    expect(approved('packages/setup/node_modules/yaml/package.json')).toBe(true)
    expect(approved('packages/setup/node_modules/yaml/debug.js')).toBe(false)
    expect(approved('packages/setup/node_modules/@deepseek-ai/schemastery/package.json')).toBe(true)
  })

  it('rejects declaration-source derivatives for existing plugin-hindsight and its setup copy', () => {
    const approved = approvedReleaseOutputs('7.10.1', PROJECT_ROOT)
    for (const prefix of [
      'packages/plugin-hindsight',
      'packages/setup/node_modules/@dsh-studio/plugin-hindsight',
    ]) {
      expect(approved(`${prefix}/package.json`)).toBe(true)
      expect(approved(`${prefix}/lib/index.js`)).toBe(true)
      expect(approved(`${prefix}/lib/index.d.ts`)).toBe(true)
      expect(approved(`${prefix}/lib/export-zip.js`)).toBe(true)
      expect(approved(`${prefix}/lib/export-zip.d.ts`)).toBe(true)
      expect(approved(`${prefix}/lib/hindsight.d.js`)).toBe(false)
      expect(approved(`${prefix}/lib/hindsight.d.ts`)).toBe(false)
      expect(approved(`${prefix}/lib/hindsight.js`)).toBe(false)
    }
  })

  it('derives no outputs from declaration-only sources', async () => {
    const root = await workspace()
    await writeFile(
      join(root, 'packages', 'plugin-x', 'src', 'host', 'hindsight.d.ts'),
      "declare module 'hindsight' {}\n",
      'utf8',
    )
    const approved = approvedReleaseOutputs('6.1.1', root)
    expect(approved('packages/plugin-x/lib/index.js')).toBe(true)
    expect(approved('packages/plugin-x/lib/index.d.ts')).toBe(true)
    expect(approved('packages/plugin-x/lib/hindsight.d.js')).toBe(false)
    expect(approved('packages/plugin-x/lib/hindsight.d.ts')).toBe(false)
    expect(approved('packages/plugin-x/lib/hindsight.js')).toBe(false)
  })

  it('parses a null-terminated status list with renames', () => {
    expect(
      parseStatus(
        ' M package.json\u0000R  docs/release-notes/v6.1.1.md\u0000docs/release-notes/v6.1.0.md\u0000?? .tmp/plan.json\u0000',
      ),
    ).toEqual([
      { status: ' M', path: 'package.json' },
      { status: 'R ', path: 'docs/release-notes/v6.1.1.md' },
      { status: '??', path: '.tmp/plan.json' },
    ])
  })

  it('reports an unexpected output and a deletion as problems', () => {
    const problems = releaseOutputProblems(
      [
        { status: ' M', path: 'package.json' },
        { status: ' D', path: 'packages/plugin-x/package.json' },
        { status: ' M', path: 'docs/releasing.md' },
      ],
      '6.1.1',
    )
    expect(problems).toEqual([
      'packages/plugin-x/package.json (D) would remove a release output',
      'docs/releasing.md (M) is outside the approved release output set',
    ])
  })
})
