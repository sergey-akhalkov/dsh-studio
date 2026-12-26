import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => '') }))
vi.mock('../lib/workspace.ts', () => workspace)
vi.mock('../lib/release-window.ts', () => releaseWindow)

beforeEach(() => {
  vi.clearAllMocks()
  vi.resetModules()
})

describe('release-prepare closeout preview', () => {
  it('prints the offline dry-run plan before naming the next step', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-release-prepare-'))
    const argv = process.argv
    const exitCode = process.exitCode
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await writeFile(join(root, 'package.json'), '{"name":"fixture","version":"0.1.0"}\n', 'utf8')
      await mkdir(join(root, 'scripts'), { recursive: true })
      await writeFile(join(root, 'scripts', 'validate-repo.ts'), '', 'utf8')
      workspace.rootDir = root
      workspace.setupDir = join(root, 'packages', 'setup')

      process.argv = ['node', 'scripts/release-prepare.ts', '--version', '9.9.9']
      await import('../release-prepare.ts')

      const output = log.mock.calls.flat().join('\n')
      expect(output).toContain('release closeout plan (v1.0.0 .. HEAD):')
      expect(output).toContain('no issues to close')
      const hint = 'next: stage the prepared tree; commit and push main (CI tags v9.9.9)'
      expect(output).toContain(hint)
      expect(output).not.toContain('commit and tag v')
      expect(releaseWindow.previousTag).toHaveBeenCalledWith(root, 'HEAD')
      expect(releaseWindow.archivedChanges).toHaveBeenCalledWith(root, 'v1.0.0', 'HEAD')
      expect(vi.mocked(execFileSync)).toHaveBeenCalledWith(
        process.execPath,
        [join(root, 'scripts', 'generate.ts'), '--guard'],
        { cwd: root, stdio: 'inherit' },
      )
      expect(vi.mocked(execFileSync)).toHaveBeenCalledWith(
        process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
        ['run', 'verify:changed'],
        { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' },
      )
      expect(output.indexOf('no issues to close')).toBeLessThan(output.indexOf(hint))
    } finally {
      process.argv = argv
      process.exitCode = exitCode
      log.mockRestore()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('uses the planner-confirmed baseline instead of deriving a previous tag', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-release-prepare-'))
    const argv = process.argv
    const exitCode = process.exitCode
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await writeFile(join(root, 'package.json'), '{"name":"fixture","version":"0.1.0"}\n', 'utf8')
      await mkdir(join(root, 'scripts'), { recursive: true })
      await writeFile(join(root, 'scripts', 'validate-repo.ts'), '', 'utf8')
      workspace.rootDir = root
      workspace.setupDir = join(root, 'packages', 'setup')
      releaseWindow.describePlan.mockReturnValue(['#9 fix-9'])
      process.argv = [
        'node',
        'scripts/release-prepare.ts',
        '--version',
        '9.9.9',
        '--from',
        'v6.1.0',
      ]
      await import('../release-prepare.ts')
      const output = log.mock.calls.flat().join('\n')
      expect(output).toContain('release closeout plan (v6.1.0 .. HEAD):')
      expect(output).toContain('#9 fix-9')
      expect(releaseWindow.previousTag).not.toHaveBeenCalled()
      expect(releaseWindow.archivedChanges).toHaveBeenCalledWith(root, 'v6.1.0', 'HEAD')
    } finally {
      process.argv = argv
      process.exitCode = exitCode
      log.mockRestore()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('skips affected-module tests and runs the static gate for an rc release', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-release-prepare-'))
    const argv = process.argv
    const exitCode = process.exitCode
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await writeFile(join(root, 'package.json'), '{"name":"fixture","version":"0.1.0"}\n', 'utf8')
      await mkdir(join(root, 'scripts'), { recursive: true })
      await writeFile(join(root, 'scripts', 'validate-repo.ts'), '', 'utf8')
      workspace.rootDir = root
      workspace.setupDir = join(root, 'packages', 'setup')

      process.argv = ['node', 'scripts/release-prepare.ts', '--version', '9.9.9-rc1']
      await import('../release-prepare.ts')

      const output = log.mock.calls.flat().join('\n')
      expect(output).toContain('release-prepare: rc release; skipping affected-module tests')
      expect(vi.mocked(execFileSync)).toHaveBeenCalledWith(
        process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
        ['run', 'verify:changed:static'],
        { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' },
      )
      expect(vi.mocked(execFileSync)).not.toHaveBeenCalledWith(
        process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
        ['run', 'verify:changed'],
        expect.anything(),
      )
    } finally {
      process.argv = argv
      process.exitCode = exitCode
      log.mockRestore()
      await rm(root, { recursive: true, force: true })
    }
  })
})
