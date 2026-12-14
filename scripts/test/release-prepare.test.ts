import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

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

describe('release-prepare closeout preview', () => {
  it('prints the offline dry-run plan before naming the next step', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-release-prepare-'))
    const argv = process.argv
    const exitCode = process.exitCode
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await writeFile(join(root, 'package.json'), '{"name":"fixture","version":"0.1.0"}\n', 'utf8')
      workspace.rootDir = root
      workspace.setupDir = join(root, 'packages', 'setup')

      process.argv = ['node', 'scripts/release-prepare.ts', '--version', '9.9.9']
      await import('../release-prepare.ts')

      const output = log.mock.calls.flat().join('\n')
      expect(output).toContain('release closeout plan (previous tag .. HEAD):')
      expect(output).toContain('no issues to close')
      const hint =
        'next: stage the prepared tree; pnpm build && pnpm validate; commit and push main (CI tags v9.9.9)'
      expect(output).toContain(hint)
      expect(output).not.toContain('commit and tag v')
      expect(releaseWindow.previousTag).toHaveBeenCalledWith(root, 'HEAD')
      expect(releaseWindow.archivedChanges).toHaveBeenCalledWith(root, 'v1.0.0', 'HEAD')
      expect(vi.mocked(execFileSync)).toHaveBeenCalledWith(
        process.execPath,
        [join(root, 'scripts', 'generate.ts')],
        { cwd: root, stdio: 'inherit' },
      )
      expect(output.indexOf('no issues to close')).toBeLessThan(output.indexOf(hint))
    } finally {
      process.argv = argv
      process.exitCode = exitCode
      log.mockRestore()
      await rm(root, { recursive: true, force: true })
    }
  })
})
