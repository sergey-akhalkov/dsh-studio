import { execFile } from 'node:child_process'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const run = promisify(execFile)

describe('session responsiveness bench harness', () => {
  it('self-checks the isolated 1553-record fixture, report fields, and unavailable intervals', async () => {
    const output = join(tmpdir(), `bench-self-check-${process.pid}.json`)
    await run(process.execPath, [
      'scripts/manual/bench-session-responsiveness.mjs',
      '--self-check',
      '--samples',
      '1',
      '--out',
      output,
    ])
    try {
      const report = JSON.parse(await readFile(output, 'utf8')) as {
        fixtures: { small: { runs: number }; large: { runs: number } }
        workflowsBundle: { package: string; version: string; libSha256: string }
        repositoryRevision: string
        intervals: Record<string, unknown>
        procedure: string
      }
      expect(report.fixtures.large.runs).toBe(1553)
      expect(report.fixtures.small.runs).toBeGreaterThan(0)
      expect(report.workflowsBundle.package).toBe('@dsh-studio/plugin-workflows')
      expect(report.workflowsBundle.libSha256).toMatch(/^[a-f0-9]{64}$/u)
      expect(report.repositoryRevision).not.toBe('')
      expect(report.procedure).toContain('bench-session-responsiveness')
      for (const key of [
        'open-click-to-frame',
        'stop-click-to-frame',
        'open-to-ready',
        'turn-start-to-first-step',
        'request-to-first-chunk',
      ]) {
        expect(report.intervals[key]).toMatchObject({ status: 'unavailable' })
      }
      const large = report.intervals.large as Record<
        string,
        { count: number; median: number; p90: number; p95: number; max: number }
      >
      for (const key of [
        'history-verification-cold',
        'history-verification-warm',
        'store-revision-proof',
      ]) {
        expect(large[key]?.count).toBe(1)
        expect(large[key]?.p95).toBeGreaterThanOrEqual(0)
      }
      // A repeat run produces the same fields and the same fixture count.
      const second = await run(process.execPath, [
        'scripts/manual/bench-session-responsiveness.mjs',
        '--self-check',
        '--samples',
        '1',
        '--small',
        '4',
        '--large',
        '8',
      ])
      const again = JSON.parse(second.stdout) as {
        fixtures: { large: { runs: number } }
        intervals: Record<string, { status?: string }>
      }
      expect(again.fixtures.large.runs).toBe(8)
      expect(again.intervals['open-click-to-frame']?.status).toBe('unavailable')
    } finally {
      await rm(output, { force: true })
    }
  }, 900_000)
})
