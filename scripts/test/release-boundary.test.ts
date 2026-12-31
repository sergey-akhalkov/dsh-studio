import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createReleaseBoundaryFixture } from './release-boundary-fixture.ts'

const workspace = vi.hoisted(() => ({
  rootDir: '',
  setupDir: '',
  listPackages: (): unknown[] => [],
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execFileSync: vi.fn((command: string, args?: readonly string[], options?: unknown) => {
      if (command === 'git') return actual.execFileSync(command, args ?? [], options as never)
      return ''
    }),
  }
})
vi.mock('../lib/workspace.ts', () => workspace)

const cleanups: Array<() => Promise<void>> = []

beforeEach(() => {
  vi.clearAllMocks()
  vi.resetModules()
})

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

describe('release preparation closeout precompute boundary', () => {
  it('prints the planner-confirmed baseline window across an intermediate tag', async () => {
    const fixture = await createReleaseBoundaryFixture()
    cleanups.push(fixture.cleanup)
    const argv = process.argv
    const exitCode = process.exitCode
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      workspace.rootDir = fixture.root
      workspace.setupDir = join(fixture.root, 'packages', 'setup')
      workspace.listPackages = () => []
      process.argv = [
        'node',
        'scripts/release-prepare.ts',
        '--version',
        '6.2.0-alpha.1',
        '--from',
        fixture.baselineTag,
      ]
      await import('../release-prepare.ts')
      const output = log.mock.calls.flat().join('\n')
      expect(output).toContain('release closeout plan (' + fixture.baselineTag + ' .. HEAD):')
      expect(output).toContain('#' + fixture.issue + ' ' + fixture.change)
      expect(warn).not.toHaveBeenCalled()
      expect(process.exitCode).not.toBe(1)
    } finally {
      process.argv = argv
      process.exitCode = exitCode
      log.mockRestore()
      warn.mockRestore()
    }
  })
})
