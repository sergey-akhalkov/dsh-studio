import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const workspace = vi.hoisted(() => ({
  rootDir: '',
  setupDir: '',
  listPackages: (): Array<{
    dir: string
    relativeDir: string
    manifest: { name: string; version: string }
  }> => [],
}))

const releaseWindow = vi.hoisted(() => ({
  archivedChanges: vi.fn(() => []),
  previousTag: vi.fn(() => 'v1.0.0'),
  planFromChanges: vi.fn(() => []),
  describePlan: vi.fn(() => ['no issues to close']),
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execFileSync: vi.fn((command: string, args?: readonly string[]) => {
      if (command === 'git' && args?.[0] === 'show' && args[1] === 'HEAD:package.json') {
        return JSON.stringify({ version: '1.0.0' })
      }
      if (command === 'git' && args?.[0] === 'tag') return ''
      if (command === 'git') throw new Error('missing fixture git object')
      return ''
    }),
  }
})
vi.mock('../lib/workspace.ts', () => workspace)
vi.mock('../lib/release-window.ts', () => releaseWindow)

const LOCKFILE = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: false
  excludeLinksFromLockfile: false

importers:

  .:
    dependencies:
      '@dsh-studio/plugin-b':
        specifier: 1.0.0
        version: link:packages/plugin-b

  packages/plugin-a:
    dependencies:
      '@dsh-studio/plugin-b':
        specifier: 1.0.0
        version: link:../plugin-b

  packages/plugin-b: {}
`

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

async function prepareFixture(
  version: string,
  input: { readonly rootDevDependencies?: Record<string, string> } = {},
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-release-prepare-pins-'))
  await writeJson(join(root, 'package.json'), {
    name: 'fixture-root',
    private: true,
    version: '1.0.0',
    dependencies: { '@dsh-studio/plugin-b': '1.0.0' },
    ...(input.rootDevDependencies === undefined
      ? {}
      : { devDependencies: input.rootDevDependencies }),
  })
  await writeJson(join(root, 'packages', 'plugin-a', 'package.json'), {
    name: '@dsh-studio/plugin-a',
    version: '1.0.0',
    dependencies: { '@dsh-studio/plugin-b': '1.0.0' },
  })
  await writeJson(join(root, 'packages', 'plugin-b', 'package.json'), {
    name: '@dsh-studio/plugin-b',
    version: '1.0.0',
  })
  await writeFile(
    join(root, 'pnpm-workspace.yaml'),
    'packages:\n  - packages/plugin-*\nautoInstallPeers: false\nlinkWorkspacePackages: true\n',
    'utf8',
  )
  await writeFile(join(root, 'pnpm-lock.yaml'), LOCKFILE, 'utf8')
  workspace.rootDir = root
  workspace.setupDir = join(root, 'packages', 'setup')
  workspace.listPackages = () => [
    {
      dir: join(root, 'packages', 'plugin-a'),
      relativeDir: 'packages/plugin-a',
      manifest: { name: '@dsh-studio/plugin-a', version: '1.0.0' },
    },
    {
      dir: join(root, 'packages', 'plugin-b'),
      relativeDir: 'packages/plugin-b',
      manifest: { name: '@dsh-studio/plugin-b', version: '1.0.0' },
    },
  ]
  process.argv = ['node', 'scripts/release-prepare.ts', '--version', version]
  return root
}

function pnpmInvocation(): { command: string; args: string[]; shell: boolean } {
  const execPath = process.env.npm_execpath ?? ''
  if (execPath.endsWith('.cjs') || execPath.endsWith('.js') || execPath.endsWith('.mjs')) {
    return { command: process.execPath, args: [execPath], shell: false }
  }
  if (execPath !== '') return { command: execPath, args: [], shell: false }
  if (process.platform === 'win32') return { command: 'pnpm.cmd', args: [], shell: true }
  return { command: 'pnpm', args: [], shell: false }
}

function readJson(file: string): Promise<Record<string, unknown>> {
  return readFile(file, 'utf8').then((text) => JSON.parse(text) as Record<string, unknown>)
}

function readLockfile(root: string): Promise<string> {
  return readFile(join(root, 'pnpm-lock.yaml'), 'utf8')
}

describe('release-prepare pinned workspace dependencies', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('updates pinned sibling specifiers and lockfile importers so frozen install validates', async () => {
    const root = await prepareFixture('1.1.0-alpha.1')
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await import('../release-prepare.ts')

      const rootManifest = await readJson(join(root, 'package.json'))
      expect(rootManifest.version).toBe('1.1.0-alpha.1')
      expect(rootManifest.dependencies).toEqual({ '@dsh-studio/plugin-b': '1.1.0-alpha.1' })

      const pluginA = await readJson(join(root, 'packages', 'plugin-a', 'package.json'))
      expect(pluginA.version).toBe('1.1.0-alpha.1')
      expect(pluginA.dependencies).toEqual({ '@dsh-studio/plugin-b': '1.1.0-alpha.1' })

      const pluginB = await readJson(join(root, 'packages', 'plugin-b', 'package.json'))
      expect(pluginB.version).toBe('1.1.0-alpha.1')

      const lockfile = await readLockfile(root)
      expect(lockfile).toContain(
        "      '@dsh-studio/plugin-b':\n        specifier: 1.1.0-alpha.1\n        version: link:packages/plugin-b",
      )
      expect(lockfile).toContain(
        "      '@dsh-studio/plugin-b':\n        specifier: 1.1.0-alpha.1\n        version: link:../plugin-b",
      )
      expect(lockfile).not.toContain('specifier: 1.0.0')

      const invocation = pnpmInvocation()
      const install = spawnSync(
        invocation.command,
        [
          ...invocation.args,
          'install',
          '--frozen-lockfile',
          '--ignore-scripts',
          '--offline',
          '--dir',
          root,
        ],
        { cwd: root, encoding: 'utf8', timeout: 30_000, shell: invocation.shell },
      )
      expect(install.error).toBeUndefined()
      expect(install.status, `${install.stdout}\n${install.stderr}`).toBe(0)
    } finally {
      log.mockRestore()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('leaves unpinned ranges and non-workspace packages untouched', async () => {
    const root = await prepareFixture('1.1.0-alpha.1', {
      rootDevDependencies: { '@dsh-studio/plugin-a': '^1.0.0' },
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const lockfileFile = join(root, 'pnpm-lock.yaml')
      const unpinnedLockfile = (await readLockfile(root)).replace(
        '  .:\n    dependencies:\n',
        "  .:\n    dependencies:\n      '@dsh-studio/plugin-a':\n        specifier: ^1.0.0\n        version: link:packages/plugin-a\n",
      )
      await writeFile(lockfileFile, unpinnedLockfile, 'utf8')
      const pluginBFile = join(root, 'packages', 'plugin-b', 'package.json')
      const pluginB = await readJson(pluginBFile)
      pluginB.optionalDependencies = { '@dsh-studio/external': '1.0.0' }
      await writeJson(pluginBFile, pluginB)

      await import('../release-prepare.ts')

      const rootManifest = await readJson(join(root, 'package.json'))
      expect(rootManifest.devDependencies).toEqual({ '@dsh-studio/plugin-a': '^1.0.0' })
      const updatedB = await readJson(pluginBFile)
      expect(updatedB.version).toBe('1.1.0-alpha.1')
      expect(updatedB.optionalDependencies).toEqual({ '@dsh-studio/external': '1.0.0' })

      const lockfile = await readLockfile(root)
      expect(lockfile).toContain(
        "      '@dsh-studio/plugin-a':\n        specifier: ^1.0.0\n        version: link:packages/plugin-a",
      )
      expect(lockfile).toContain(
        "      '@dsh-studio/plugin-b':\n        specifier: 1.1.0-alpha.1\n        version: link:packages/plugin-b",
      )
      expect(lockfile).not.toContain('specifier: 1.0.0\n        version: link:../plugin-b')
    } finally {
      log.mockRestore()
      await rm(root, { recursive: true, force: true })
    }
  })
})
