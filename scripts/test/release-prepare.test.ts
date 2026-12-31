import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const control = vi.hoisted(() => ({
  generateFailures: 0,
  gateFailures: 0,
  onGenerate: undefined as (() => void) | undefined,
  onGate: undefined as (() => void) | undefined,
  generateCalls: 0,
  gateCalls: 0,
  gateOptions: [] as Array<Record<string, unknown>>,
  gateArgs: [] as string[][],
}))

const workspace = vi.hoisted(() => ({
  rootDir: '',
  setupDir: '',
  listPackages: (): unknown[] => [],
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
    execFileSync: vi.fn((command: string, args?: readonly string[], options?: unknown) => {
      if (command === 'git') return actual.execFileSync(command, args ?? [], options as never)
      const list = Array.isArray(args) ? args.map((arg) => String(arg)) : []
      if (command === process.execPath && list.some((arg) => arg.endsWith('generate.ts'))) {
        control.generateCalls += 1
        control.onGenerate?.()
        if (control.generateFailures > 0) {
          control.generateFailures -= 1
          throw new Error('generator failed')
        }
        return ''
      }
      if (command === 'pnpm' || command === 'pnpm.cmd') {
        control.gateCalls += 1
        control.gateArgs.push(list)
        control.gateOptions.push((options ?? {}) as Record<string, unknown>)
        control.onGate?.()
        if (control.gateFailures > 0) {
          control.gateFailures -= 1
          throw new Error('gate failed')
        }
        return ''
      }
      throw new Error(`unexpected executable in release-prepare test: ${command} ${list.join(' ')}`)
    }),
  }
})

vi.mock('../lib/workspace.ts', () => workspace)
vi.mock('../lib/release-window.ts', () => releaseWindow)

const roots: string[] = []

beforeEach(() => {
  vi.clearAllMocks()
  control.generateFailures = 0
  control.gateFailures = 0
  control.onGenerate = undefined
  control.onGate = undefined
  control.generateCalls = 0
  control.gateCalls = 0
  control.gateOptions = []
  control.gateArgs = []
  workspace.rootDir = ''
  workspace.setupDir = ''
  workspace.listPackages = () => []
  releaseWindow.previousTag.mockReturnValue('v1.0.0')
  releaseWindow.planFromChanges.mockReturnValue([])
  releaseWindow.describePlan.mockReturnValue(['no issues to close'])
})

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

function git(root: string, args: readonly string[]): string {
  return String(execFileSync('git', [...args], { cwd: root, encoding: 'utf8' } as never)).trim()
}

async function createRepo(
  version: string,
  options: {
    tags?: readonly string[]
    publishedTags?: readonly string[]
    extraFiles?: Record<string, string>
  } = {},
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-release-prepare-'))
  roots.push(root)
  const packageFiles: Record<string, string> = {
    'package.json': JSON.stringify(
      {
        name: 'dsh-studio',
        version,
        devDependencies: { '@dsh-studio/a': version },
      },
      null,
      2,
    ),
    'packages/plugin-a/package.json': JSON.stringify({ name: '@dsh-studio/a', version }, null, 2),
    'packages/setup/package.json': JSON.stringify(
      {
        name: '@dsh-studio/setup',
        version,
        dependencies: { '@dsh-studio/a': version },
      },
      null,
      2,
    ),
    'pnpm-lock.yaml': [
      "lockfileVersion: '9.0'",
      '',
      'importers:',
      '',
      '  .:',
      '    dependencies:',
      "      '@dsh-studio/a':",
      `        specifier: ${version}`,
      `        version: ${version}`,
      '',
    ].join('\n'),
    'src/product.ts': 'export const product = 1\n',
    ...options.extraFiles,
  }
  for (const [relative, content] of Object.entries(packageFiles)) {
    const file = join(root, relative)
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, `${content}${content.endsWith('\n') ? '' : '\n'}`, 'utf8')
  }
  await mkdir(join(root, 'scripts'), { recursive: true })
  await mkdir(join(root, 'release-notes'), { recursive: true })
  await writeFile(join(root, 'scripts', 'validate-repo.ts'), '', 'utf8')
  git(root, ['init', '--initial-branch=main'])
  git(root, ['config', 'user.name', 'Release Test'])
  git(root, ['config', 'user.email', 'release@example.invalid'])
  git(root, ['add', '-A'])
  git(root, ['commit', '-m', 'fixture'])
  for (const tag of options.tags ?? []) git(root, ['tag', tag])
  if ((options.publishedTags ?? []).length > 0) {
    const remote = await mkdtemp(join(tmpdir(), 'dsh-release-prepare-remote-'))
    roots.push(remote)
    git(remote, ['init', '--bare'])
    git(root, ['remote', 'add', 'origin', remote])
    for (const tag of options.publishedTags ?? []) git(root, ['push', 'origin', `refs/tags/${tag}`])
  }
  workspace.rootDir = root
  workspace.setupDir = join(root, 'packages', 'setup')
  workspace.listPackages = () => [
    {
      dir: join(root, 'packages', 'plugin-a'),
      manifest: { name: '@dsh-studio/a', version },
    },
  ]
  return root
}

async function runPrepare(
  args: readonly string[],
): Promise<{ code: number; output: string; errors: string }> {
  const argv = process.argv
  const exitCode = process.exitCode
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    process.argv = ['node', 'scripts/release-prepare.ts', ...args]
    vi.resetModules()
    await import('../release-prepare.ts')
    return {
      code: Number(process.exitCode ?? 0),
      output: log.mock.calls.flat().join('\n'),
      errors: error.mock.calls.flat().join('\n'),
    }
  } finally {
    process.argv = argv
    process.exitCode = exitCode
    log.mockRestore()
    error.mockRestore()
  }
}

async function versionFile(
  root: string,
  relative = 'packages/setup/package.json',
): Promise<string> {
  return (JSON.parse(readFileSync(join(root, relative), 'utf8')) as { version: string }).version
}

describe('release preparation closeout preview', () => {
  it('prints the offline dry-run plan before naming the next step', async () => {
    await createRepo('9.0.0')
    releaseWindow.describePlan.mockReturnValue(['no issues to close'])
    const result = await runPrepare(['--version', '9.1.0-alpha.1'])
    expect(result.code).toBe(0)
    expect(result.output).toContain('release closeout plan (v1.0.0 .. HEAD):')
    expect(result.output).toContain('no issues to close')
    expect(result.output).toContain(
      'next: stage the prepared tree; commit and push main (CI tags v9.1.0-alpha.1)',
    )
    expect(releaseWindow.previousTag).toHaveBeenCalledWith(workspace.rootDir, 'HEAD')
    expect(releaseWindow.archivedChanges).toHaveBeenCalledWith(workspace.rootDir, 'v1.0.0', 'HEAD')
    expect(control.generateCalls).toBe(1)
    expect(control.gateCalls).toBe(1)
    expect(control.gateOptions[0]?.shell).toBe(process.platform === 'win32')
    expect(control.gateOptions[0]?.env).toBeUndefined()
  })

  it('uses the planner-confirmed baseline instead of deriving a previous tag', async () => {
    await createRepo('9.0.0')
    releaseWindow.describePlan.mockReturnValue(['#9 fix-9'])
    const result = await runPrepare(['--version', '9.1.0-alpha.1', '--from', 'v6.1.0'])
    expect(result.code).toBe(0)
    expect(result.output).toContain('release closeout plan (v6.1.0 .. HEAD):')
    expect(result.output).toContain('#9 fix-9')
    expect(releaseWindow.previousTag).not.toHaveBeenCalled()
    expect(releaseWindow.archivedChanges).toHaveBeenCalledWith(workspace.rootDir, 'v6.1.0', 'HEAD')
  })
})

describe('release channel gates', () => {
  it('runs the static gate and skips affected-module tests for alpha', async () => {
    await createRepo('10.1.1')
    const result = await runPrepare(['--version', '11.1.0-alpha.1'])
    expect(result.code).toBe(0)
    expect(result.output).toContain(
      'release-prepare: alpha release; skipping affected-module tests',
    )
    expect(control.gateArgs[0]).toEqual(['run', 'verify:changed:static'])
  })

  it('runs the full gate for rc', async () => {
    await createRepo('11.1.0-alpha.1')
    const result = await runPrepare(['--version', '11.1.0-rc.1'])
    expect(result.code).toBe(0)
    expect(control.gateArgs[0]).toEqual(['run', 'verify:changed'])
    expect(control.gateOptions[0]?.env).toBeUndefined()
    expect(control.gateOptions[0]?.shell).toBe(process.platform === 'win32')
    expect(control.gateCalls).toBe(1)
  })

  it('runs the full gate with DSH updates disabled for stable', async () => {
    const root = await createRepo('11.1.0-rc.1', {
      tags: ['v11.1.0-rc.1'],
      publishedTags: ['v11.1.0-rc.1'],
    })
    const result = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(result.code).toBe(0)
    expect(control.gateArgs[0]).toEqual(['run', 'verify:changed'])
    expect(control.gateCalls).toBe(1)
    const env = control.gateOptions[0]?.env as NodeJS.ProcessEnv | undefined
    expect(env?.DSH_SKIP_UPDATE).toBe('1')
    expect(await versionFile(root)).toBe('11.1.0')
  })
})

describe('release transitions', () => {
  it('allows alpha to the next alpha on the same base', async () => {
    await createRepo('11.1.0-alpha.1')
    const result = await runPrepare(['--version', '11.1.0-alpha.2'])
    expect(result.code).toBe(0)
  })

  it('allows rc defect to return to the next alpha', async () => {
    await createRepo('11.1.0-rc.1', {
      tags: ['v11.1.0-alpha.1', 'v11.1.0-rc.1'],
    })
    const result = await runPrepare(['--version', '11.1.0-alpha.2'])
    expect(result.code).toBe(0)
  })

  it('allows the next unused rc after a defect alpha', async () => {
    await createRepo('11.1.0-alpha.2', {
      tags: ['v11.1.0-alpha.1', 'v11.1.0-rc.1'],
    })
    const result = await runPrepare(['--version', '11.1.0-rc.2'])
    expect(result.code).toBe(0)
  })

  it('allows stable to start a higher base alpha.1', async () => {
    await createRepo('11.1.0', { tags: ['v11.1.0'] })
    const result = await runPrepare(['--version', '11.2.0-alpha.1'])
    expect(result.code).toBe(0)
  })

  it('allows stable to start a higher base rc.1 without alpha', async () => {
    await createRepo('11.1.0', { tags: ['v11.1.0'] })
    const result = await runPrepare(['--version', '11.2.0-rc.1'])
    expect(result.code).toBe(0)
  })

  it('allows an rc defect fix to the next rc on the same base', async () => {
    await createRepo('11.1.0-rc.1', { tags: ['v11.1.0-rc.1'] })
    const result = await runPrepare(['--version', '11.1.0-rc.2'])
    expect(result.code).toBe(0)
  })

  it('uses the committed rc number when local tags are missing or incomplete', async () => {
    await createRepo('11.1.0-rc.3', { tags: ['v11.1.0-rc.1'] })
    const lower = await runPrepare(['--version', '11.1.0-rc.2'])
    expect(lower.code).toBe(1)
    expect(lower.errors).toContain('must be rc.4 on the same base')
    const next = await runPrepare(['--version', '11.1.0-rc.4'])
    expect(next.code).toBe(0)
  })

  it('migrates legacy 11.0.0-rc141 to 11.1.0-alpha.1', async () => {
    await createRepo('11.0.0-rc141')
    const result = await runPrepare(['--version', '11.1.0-alpha.1'])
    expect(result.code).toBe(0)
  })

  it('refuses legacy migration to any other base', async () => {
    await createRepo('11.0.0-rc141')
    const result = await runPrepare(['--version', '11.2.0-alpha.1'])
    expect(result.code).toBe(1)
    expect(result.errors).toContain('legacy migration is allowed only from 11.0.0-rc141')
  })

  it('refuses a different legacy source version', async () => {
    await createRepo('11.0.0-rc140')
    const result = await runPrepare(['--version', '11.1.0-alpha.1'])
    expect(result.code).toBe(1)
    expect(result.errors).toContain('legacy migration is allowed only from 11.0.0-rc141')
  })

  it.each([
    [
      'rc on a different base',
      '11.1.0-rc.1',
      ['--version', '11.2.0-rc.2'],
      'must stay on base 11.1.0',
    ],
    ['rc.2 directly after stable', '11.1.0', ['--version', '11.2.0-rc.2'], 'must start at .1'],
    [
      'higher-base alpha before stable',
      '11.1.0-alpha.1',
      ['--version', '11.2.0-alpha.1'],
      'same base',
    ],
    ['alpha to a different base', '11.1.0-alpha.1', ['--version', '11.2.0-alpha.2'], 'same base'],
    ['stable without --from-rc', '11.1.0-rc.1', ['--version', '11.1.0'], 'requires --from-rc'],
    [
      'stable from a different-base rc',
      '11.1.0-rc.1',
      ['--version', '11.2.0', '--from-rc', 'v11.1.0-rc.1'],
      'same base',
    ],
    [
      'alpha with --from-rc',
      '11.0.0',
      ['--version', '11.1.0-alpha.1', '--from-rc', 'v11.0.0-rc.1'],
      'only valid for a stable release',
    ],
  ])('refuses %s', async (_label, version, args, message) => {
    await createRepo(
      version,
      version === '11.1.0-rc.1' ? { tags: ['v11.1.0-rc.1'], publishedTags: ['v11.1.0-rc.1'] } : {},
    )
    const result = await runPrepare(args)
    expect(result.code).toBe(1)
    expect(result.errors).toContain(message)
  })

  it('refuses stable naming an absent source rc tag', async () => {
    await createRepo('11.1.0-rc.1')
    const result = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(result.code).toBe(1)
    expect(result.errors).toContain('does not exist or is not published')
  })

  it('refuses a local rc tag that was never published to origin', async () => {
    await createRepo('11.1.0-rc.1', { tags: ['v11.1.0-rc.1'] })
    const result = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(result.code).toBe(1)
    expect(result.errors).toContain('is not published to origin')
  })

  it('refuses stable naming a different rc than committed HEAD', async () => {
    await createRepo('11.1.0-rc.1', { tags: ['v11.1.0-rc.1'], publishedTags: ['v11.1.0-rc.1'] })
    const result = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.2'])
    expect(result.code).toBe(1)
    expect(result.errors).toContain('must name --from-rc v11.1.0-rc.1')
  })

  it('refuses a working-tree target that matches neither HEAD nor the request', async () => {
    const root = await createRepo('11.1.0-alpha.1')
    const file = join(root, 'packages', 'setup', 'package.json')
    const manifest = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    manifest.version = '11.1.0-alpha.9'
    writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    const result = await runPrepare(['--version', '11.1.0-alpha.2'])
    expect(result.code).toBe(1)
    expect(result.errors).toContain('match neither committed HEAD')
    expect(await versionFile(root)).toBe('11.1.0-alpha.9')
    expect(control.generateCalls).toBe(0)
  })

  it('refuses a conflicting root manifest version before writing anything', async () => {
    const root = await createRepo('11.1.0-alpha.1')
    const rootFile = join(root, 'package.json')
    const manifest = JSON.parse(readFileSync(rootFile, 'utf8')) as Record<string, unknown>
    manifest.version = '11.1.0-alpha.9'
    writeFileSync(rootFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    const result = await runPrepare(['--version', '11.1.0-alpha.2'])
    expect(result.code).toBe(1)
    expect(result.errors).toContain('match neither committed HEAD')
    expect(await versionFile(root, 'package.json')).toBe('11.1.0-alpha.9')
    expect(await versionFile(root)).toBe('11.1.0-alpha.1')
    expect(control.generateCalls).toBe(0)
  })
})

describe('stable content equivalence', () => {
  it('refuses pre-bump product changes outside release notes', async () => {
    const root = await createRepo('11.1.0-rc.1', {
      tags: ['v11.1.0-rc.1'],
      publishedTags: ['v11.1.0-rc.1'],
    })
    writeFileSync(join(root, 'src', 'product.ts'), 'export const product = 2\n', 'utf8')
    writeFileSync(join(root, 'release-notes', 'v11.1.0.md'), '# stable\n', { encoding: 'utf8' })
    const result = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(result.code).toBe(1)
    expect(result.errors).toContain('stable source tree differs from v11.1.0-rc.1: src/product.ts')
    expect(await versionFile(root)).toBe('11.1.0-rc.1')
  })

  it('accepts archive-only OpenSpec changes merged after the source rc', async () => {
    const root = await createRepo('11.1.0-rc.1', {
      tags: ['v11.1.0-rc.1'],
      publishedTags: ['v11.1.0-rc.1'],
      extraFiles: {
        'openspec/specs/demo/spec.md': '# Demo',
        'openspec/changes/demo/proposal.md': '# Demo proposal\n',
      },
    })
    await mkdir(join(root, 'openspec', 'changes', 'archive', '2026-12-31-demo'), {
      recursive: true,
    })
    await writeFile(
      join(root, 'openspec', 'changes', 'archive', '2026-12-31-demo', 'proposal.md'),
      '# Archived demo\n',
      'utf8',
    )
    await writeFile(
      join(root, 'openspec', 'specs', 'demo', 'spec.md'),
      '# Demo\n\nSynced spec\n',
      'utf8',
    )
    await rm(join(root, 'openspec', 'changes', 'demo'), { recursive: true, force: true })
    git(root, ['add', '-A'])
    git(root, ['commit', '-m', 'archive: demo'])
    const result = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(result.code).toBe(0)
    expect(await versionFile(root)).toBe('11.1.0')
  })

  it('refuses non-archive OpenSpec changes merged after the source rc', async () => {
    const root = await createRepo('11.1.0-rc.1', {
      tags: ['v11.1.0-rc.1'],
      publishedTags: ['v11.1.0-rc.1'],
      extraFiles: { 'openspec/config.yaml': 'context: old\n' },
    })
    await writeFile(join(root, 'openspec', 'config.yaml'), 'context: changed\n', 'utf8')
    git(root, ['add', '-A'])
    git(root, ['commit', '-m', 'edit openspec config'])
    const result = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(result.code).toBe(1)
    expect(result.errors).toContain(
      'stable source tree differs from v11.1.0-rc.1: openspec/config.yaml',
    )
  })
  it('refuses deleting an active change when only a different archived change matches the suffix', async () => {
    const root = await createRepo('11.1.0-rc.1', {
      tags: ['v11.1.0-rc.1'],
      publishedTags: ['v11.1.0-rc.1'],
      extraFiles: {
        'openspec/changes/demo/proposal.md': '# Demo\n',
        'openspec/changes/archive/2026-12-31-other-demo/proposal.md': '# Other\n',
      },
    })
    await rm(join(root, 'openspec', 'changes', 'demo'), { recursive: true, force: true })
    git(root, ['add', '-A'])
    git(root, ['commit', '-m', 'delete demo without archive'])
    const result = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(result.code).toBe(1)
    expect(result.errors).toContain('openspec/changes/demo/proposal.md')
  })
  it('accepts normal stable regeneration with only version transforms and release notes', async () => {
    const root = await createRepo('11.1.0-rc.1', {
      tags: ['v11.1.0-rc.1'],
      publishedTags: ['v11.1.0-rc.1'],
    })
    writeFileSync(join(root, 'release-notes', 'v11.1.0.md'), '# stable\n', { encoding: 'utf8' })
    const result = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(result.code).toBe(0)
    expect(await versionFile(root)).toBe('11.1.0')
    expect(await versionFile(root, 'package.json')).toBe('11.1.0')
  })

  it('refuses changed vendored runtime between stable attempts', async () => {
    const root = await createRepo('11.1.0-rc.1', {
      tags: ['v11.1.0-rc.1'],
      publishedTags: ['v11.1.0-rc.1'],
      extraFiles: {
        'packages/setup/node_modules/@dsh-studio/a/runtime.js': 'export const runtime = 1\n',
      },
    })
    control.generateFailures = 1
    const first = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(first.code).toBe(1)
    writeFileSync(
      join(root, 'packages', 'setup', 'node_modules', '@dsh-studio', 'a', 'runtime.js'),
      'export const runtime = 2\n',
      'utf8',
    )
    const retry = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(retry.code).toBe(1)
    expect(retry.errors).toContain('stable content differs from v11.1.0-rc.1')
  })

  it('refuses unrelated lockfile content between stable attempts', async () => {
    const root = await createRepo('11.1.0-rc.1', {
      tags: ['v11.1.0-rc.1'],
      publishedTags: ['v11.1.0-rc.1'],
    })
    control.generateFailures = 1
    const first = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(first.code).toBe(1)
    const lockfile = join(root, 'pnpm-lock.yaml')
    writeFileSync(lockfile, `${readFileSync(lockfile, 'utf8')}# unrelated change\n`, 'utf8')
    const retry = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(retry.code).toBe(1)
    expect(retry.errors).toContain('pnpm-lock.yaml')
  })

  it('refuses a changed DSH pin between stable attempts', async () => {
    const root = await createRepo('11.1.0-rc.1', {
      tags: ['v11.1.0-rc.1'],
      publishedTags: ['v11.1.0-rc.1'],
      extraFiles: {
        'package.json': JSON.stringify(
          {
            name: 'dsh-studio',
            version: '11.1.0-rc.1',
            devDependencies: {
              '@dsh-studio/a': '11.1.0-rc.1',
              '@deepseek-ai/dsh': '0.4.0-rc.2',
            },
          },
          null,
          2,
        ),
      },
    })
    control.generateFailures = 1
    const first = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(first.code).toBe(1)
    const manifestFile = join(root, 'package.json')
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as {
      devDependencies: Record<string, string>
    }
    manifest.devDependencies['@deepseek-ai/dsh'] = '0.4.0'
    writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    const retry = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(retry.code).toBe(1)
    expect(retry.errors).toContain('package.json')
  })

  it('refuses an automatic DSH update made during the stable gate', async () => {
    const root = await createRepo('11.1.0-rc.1', {
      tags: ['v11.1.0-rc.1'],
      publishedTags: ['v11.1.0-rc.1'],
      extraFiles: {
        'package.json': JSON.stringify(
          {
            name: 'dsh-studio',
            version: '11.1.0-rc.1',
            devDependencies: {
              '@dsh-studio/a': '11.1.0-rc.1',
              '@deepseek-ai/dsh': '0.4.0-rc.2',
            },
          },
          null,
          2,
        ),
      },
    })
    control.onGate = () => {
      const manifestFile = join(root, 'package.json')
      const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as {
        devDependencies: Record<string, string>
      }
      manifest.devDependencies['@deepseek-ai/dsh'] = '0.4.0'
      writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    }
    const result = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(result.code).toBe(1)
    expect(result.errors).toContain('package.json')
    const env = control.gateOptions[0]?.env as NodeJS.ProcessEnv | undefined
    expect(env?.DSH_SKIP_UPDATE).toBe('1')
  })
})

describe('stable retry preparation', () => {
  it('retries a generator failure with the same command and preserves unrelated files', async () => {
    const root = await createRepo('11.1.0-rc.1', {
      tags: ['v11.1.0-rc.1'],
      publishedTags: ['v11.1.0-rc.1'],
    })
    writeFileSync(join(root, 'notes.txt'), 'keep me\n', 'utf8')
    control.generateFailures = 1
    const first = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(first.code).toBe(1)
    expect(first.errors).toContain('generator failed')
    expect(await versionFile(root)).toBe('11.1.0')
    const second = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(second.code).toBe(0)
    expect(control.generateCalls).toBe(2)
    expect(control.gateCalls).toBe(1)
    expect(readFileSync(join(root, 'notes.txt'), 'utf8')).toBe('keep me\n')
    expect(await versionFile(root)).toBe('11.1.0')
  })

  it('retries a gate failure with the same command and preserves unrelated files', async () => {
    const root = await createRepo('11.1.0-rc.1', {
      tags: ['v11.1.0-rc.1'],
      publishedTags: ['v11.1.0-rc.1'],
    })
    writeFileSync(join(root, 'notes.txt'), 'keep me\n', 'utf8')
    control.gateFailures = 1
    const first = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(first.code).toBe(1)
    expect(first.errors).toContain('gate failed')
    expect(await versionFile(root)).toBe('11.1.0')
    const second = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(second.code).toBe(0)
    expect(control.generateCalls).toBe(2)
    expect(control.gateCalls).toBe(2)
    expect(readFileSync(join(root, 'notes.txt'), 'utf8')).toBe('keep me\n')
    expect(await versionFile(root)).toBe('11.1.0')
  })

  it('retries a partially completed version bump with the same command', async () => {
    const root = await createRepo('11.1.0-rc.1', {
      tags: ['v11.1.0-rc.1'],
      publishedTags: ['v11.1.0-rc.1'],
    })
    control.generateFailures = 1
    const first = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(first.code).toBe(1)
    const setupFile = join(root, 'packages', 'setup', 'package.json')
    const setup = JSON.parse(readFileSync(setupFile, 'utf8')) as Record<string, unknown>
    setup.version = '11.1.0-rc.1'
    writeFileSync(setupFile, `${JSON.stringify(setup, null, 2)}\n`, 'utf8')
    const retry = await runPrepare(['--version', '11.1.0', '--from-rc', 'v11.1.0-rc.1'])
    expect(retry.code).toBe(0)
    expect(await versionFile(root)).toBe('11.1.0')
    expect(await versionFile(root, 'package.json')).toBe('11.1.0')
  })
})
