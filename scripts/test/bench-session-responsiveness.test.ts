import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const run = promisify(execFile)

const DSH_INTERVALS = [
  'open-click-to-frame',
  'stop-click-to-frame',
  'open-to-ready',
  'turn-start-to-first-step',
  'request-to-first-chunk',
] as const

interface IntervalStats {
  status?: string
  reason?: string
  unit?: string
  count?: number
  median?: number
  p90?: number
  p95?: number
  max?: number
}

interface BenchReport {
  fixtures: { small: { runs: number }; large: { runs: number } }
  workflowsBundle: { package: string; version: string; libSha256: string }
  repositoryRevision: string
  intervals: Record<string, Record<string, IntervalStats>>
  acceptance: {
    status: 'passed' | 'failed' | 'incomplete'
    checked: Array<{
      size: string
      interval: string
      p95: number
      thresholdMs: number
      pass: boolean
    }>
    violations: Array<{ size: string; interval: string; p95: number; thresholdMs: number }>
    unavailable: Array<{ size: string; interval: string; reason: string }>
    externalModelLatency: Record<string, IntervalStats>
  }
  procedure: string
}

describe('session responsiveness bench harness', () => {
  it('self-checks the isolated 1553-record fixture and keeps DSH intervals unavailable without a compatible build', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bench-self-check-'))
    const output = join(directory, 'report.json')
    try {
      await run(process.execPath, [
        'scripts/manual/bench-session-responsiveness.mjs',
        '--self-check',
        '--samples',
        '1',
        '--out',
        output,
      ])
      const report = JSON.parse(await readFile(output, 'utf8')) as BenchReport
      expect(report.fixtures.large.runs).toBe(1553)
      expect(report.fixtures.small.runs).toBeGreaterThan(0)
      expect(report.workflowsBundle.package).toBe('@dsh-studio/plugin-workflows')
      expect(report.workflowsBundle.libSha256).toMatch(/^[a-f0-9]{64}$/u)
      expect(report.repositoryRevision).not.toBe('')
      expect(report.procedure).toContain('bench-session-responsiveness')
      expect(report.procedure).toContain('--dsh-measurements')
      for (const size of ['small', 'large'] as const) {
        for (const key of DSH_INTERVALS) {
          expect(report.intervals[size]?.[key]).toMatchObject({ status: 'unavailable' })
        }
        for (const key of [
          'history-verification-cold',
          'history-verification-warm',
          'store-revision-proof',
        ]) {
          const entry = report.intervals[size]?.[key]
          expect(entry?.count).toBe(1)
          expect(entry?.p95).toBeGreaterThanOrEqual(0)
        }
      }
      expect(report.acceptance.status).toBe('incomplete')
      expect(report.acceptance.violations).toEqual([])
      expect(report.acceptance.unavailable).toHaveLength(DSH_INTERVALS.length * 2)
      for (const size of ['small', 'large']) {
        expect(report.acceptance.externalModelLatency[size]?.status).toBe('unavailable')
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
      const again = JSON.parse(second.stdout) as BenchReport
      expect(again.fixtures.large.runs).toBe(8)
      expect(again.intervals.large?.['open-click-to-frame']?.status).toBe('unavailable')
      expect(again.acceptance.status).toBe('incomplete')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 900_000)

  it('checks each history size independently against p95 thresholds from compatible fixture samples', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bench-dsh-fixture-'))
    try {
      const passingSamples = {
        'open-click-to-frame': [40, 55, 70],
        'stop-click-to-frame': [30, 45, 60],
        'open-to-ready': [300, 500, 700],
        'turn-start-to-first-step': [800, 1200, 1800],
        'request-to-first-chunk': [18_000, 20_000, 24_000],
      }
      const fixture = {
        dsh: { version: '0.2.2-rc.5', compatible: true, source: 'fixture' },
        small: passingSamples,
        large: passingSamples,
      }
      const fixturePath = join(directory, 'passing.json')
      const output = join(directory, 'passing-report.json')
      await writeFile(fixturePath, JSON.stringify(fixture), 'utf8')
      await run(process.execPath, [
        'scripts/manual/bench-session-responsiveness.mjs',
        '--self-check',
        '--samples',
        '1',
        '--small',
        '2',
        '--large',
        '8',
        '--dsh-measurements',
        fixturePath,
        '--out',
        output,
      ])
      const passing = JSON.parse(await readFile(output, 'utf8')) as BenchReport
      expect(passing.intervals.small?.['open-click-to-frame']).toMatchObject({
        unit: 'ms',
        count: 3,
        p95: 70,
      })
      expect(passing.intervals.large?.['turn-start-to-first-step']?.p95).toBe(1800)
      expect(passing.acceptance.status).toBe('passed')
      expect(passing.acceptance.violations).toEqual([])
      expect(passing.acceptance.checked).toHaveLength(8)
      expect(passing.acceptance.externalModelLatency.small).toMatchObject({
        status: 'measured',
        p95: 24_000,
      })

      const failing = {
        ...fixture,
        large: { ...passingSamples, 'open-click-to-frame': [90, 110, 130] },
      }
      const failingPath = join(directory, 'failing.json')
      const failingOutput = join(directory, 'failing-report.json')
      await writeFile(failingPath, JSON.stringify(failing), 'utf8')
      await run(process.execPath, [
        'scripts/manual/bench-session-responsiveness.mjs',
        '--self-check',
        '--samples',
        '1',
        '--small',
        '2',
        '--large',
        '8',
        '--dsh-measurements',
        failingPath,
        '--out',
        failingOutput,
      ])
      const rejected = JSON.parse(await readFile(failingOutput, 'utf8')) as BenchReport
      expect(rejected.acceptance.status).toBe('failed')
      expect(rejected.acceptance.violations).toEqual([
        { size: 'large', interval: 'open-click-to-frame', p95: 130, thresholdMs: 100, pass: false },
      ])
      expect(
        rejected.acceptance.checked.find(
          (row) => row.size === 'large' && row.interval === 'open-click-to-frame',
        )?.pass,
      ).toBe(false)
      expect(
        rejected.acceptance.checked.find(
          (row) => row.size === 'small' && row.interval === 'open-click-to-frame',
        )?.pass,
      ).toBe(true)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 900_000)
})
