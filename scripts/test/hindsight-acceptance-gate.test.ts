import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { verifyHindsightAcceptance } from '../check-hindsight-acceptance.ts'

const CHANGE = 'rework-hindsight-cluster-memory'
const cleanups: string[] = []

afterEach(() => {
  for (const directory of cleanups.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-hindsight-acceptance-gate-'))
  cleanups.push(root)
  return root
}

function writeReport(
  root: string,
  report: Record<string, unknown> | string,
  archived = false,
): string {
  const change = archived ? `2026-12-30-${CHANGE}` : CHANGE
  const directory = archived
    ? join(root, 'openspec', 'changes', 'archive', change)
    : join(root, 'openspec', 'changes', change)
  mkdirSync(join(directory, 'reviews', 'acceptance'), { recursive: true })
  const path = join(directory, 'reviews', 'acceptance', 'hindsight-windows.json')
  writeFileSync(path, typeof report === 'string' ? report : JSON.stringify(report), 'utf8')
  return path
}

function passReport(): Record<string, unknown> {
  return {
    kind: 'hindsight-windows-acceptance',
    result: 'pass',
    checks: [
      { id: 'preflight', required: true, status: 'passed' },
      { id: 'optional-skip', required: false, status: 'blocked' },
    ],
    summary: { passed: 1, failed: 0, blocked: 0, total: 1 },
  }
}

describe('Hindsight acceptance release gate', () => {
  it('allows repositories without a tracked Hindsight acceptance report', () => {
    expect(verifyHindsightAcceptance(workspace())).toMatchObject({ ok: true, reports: [] })
  })

  it('blocks a blocked, failed or malformed report for this change', () => {
    for (const report of [
      { ...passReport(), result: 'blocked' },
      { ...passReport(), result: 'failed' },
      { ...passReport(), checks: [{ id: 'x', required: true, status: 'failed' }] },
      { ...passReport(), summary: { passed: 0, failed: 0, blocked: 1, total: 1 } },
      { ...passReport(), kind: 'other-tool' },
      '{broken',
    ]) {
      const root = workspace()
      writeReport(root, report)
      expect(verifyHindsightAcceptance(root).ok, JSON.stringify(report)).toBe(false)
    }
  })

  it('accepts a real pass report in the active or archived change directory', () => {
    const active = workspace()
    writeReport(active, passReport())
    expect(verifyHindsightAcceptance(active)).toMatchObject({ ok: true })
    const archived = workspace()
    writeReport(archived, passReport(), true)
    expect(verifyHindsightAcceptance(archived).reports).toHaveLength(1)
    expect(verifyHindsightAcceptance(archived)).toMatchObject({ ok: true })
  })

  it('allows a blocked report only for an rc with explicit owner-requested interim trailer', () => {
    const gitCommit = (root: string, subject: string, body: string): void => {
      execFileSync('git', ['add', '.'], { cwd: root, stdio: 'ignore' })
      execFileSync(
        'git',
        [
          '-c',
          'user.name=Acceptance Test',
          '-c',
          'user.email=acceptance@example.invalid',
          'commit',
          '-m',
          body === '' ? subject : `${subject}\n\n${body}`,
        ],
        { cwd: root, stdio: 'ignore' },
      )
    }
    const commit = (root: string, version: string, subject: string, body = ''): void => {
      writeFileSync(join(root, 'package.json'), JSON.stringify({ version }), 'utf8')
      execFileSync('git', ['init', '--initial-branch=main'], { cwd: root, stdio: 'ignore' })
      gitCommit(root, subject, body)
    }

    const interim = workspace()
    const report = writeReport(interim, { ...passReport(), result: 'blocked' })
    expect(report).toContain(`${CHANGE}`)
    commit(
      interim,
      '11.0.0-rc127',
      'release: v11.0.0-rc127',
      'Hindsight-Interim-Release: owner-requested',
    )
    expect(verifyHindsightAcceptance(interim)).toMatchObject({ ok: true, interim: true })

    const noTrailer = workspace()
    writeReport(noTrailer, { ...passReport(), result: 'blocked' })
    commit(noTrailer, '11.0.0-rc127', 'release: v11.0.0-rc127')
    expect(verifyHindsightAcceptance(noTrailer)).toMatchObject({ ok: false })

    const stable = workspace()
    writeReport(stable, { ...passReport(), result: 'blocked' })
    commit(stable, '11.0.0', 'release: v11.0.0', 'Hindsight-Interim-Release: owner-requested')
    expect(verifyHindsightAcceptance(stable)).toMatchObject({ ok: false })
  })

  it('wires the gate before publication and before market generation', () => {
    const workflow = parse(
      readFileSync(
        join(import.meta.dirname, '..', '..', '.github', 'workflows', 'release.yml'),
        'utf8',
      ),
    ) as {
      jobs?: Record<string, { needs?: string; steps?: Array<{ run?: string }> }>
    }
    const gateSteps = workflow.jobs?.gate?.steps ?? []
    const gateIndex = gateSteps.findIndex((step) =>
      step.run?.includes('scripts/check-hindsight-acceptance.ts'),
    )
    const classifyIndex = gateSteps.findIndex((step) =>
      step.run?.includes('scripts/check-automated-release.ts'),
    )
    expect(gateIndex).toBeGreaterThanOrEqual(0)
    expect(gateIndex).toBeLessThan(classifyIndex)
    expect(workflow.jobs?.publish?.needs).toBe('gate')
    const market = readFileSync(join(import.meta.dirname, '..', 'generate-market.ts'), 'utf8')
    expect(market).toContain('verifyHindsightAcceptance()')
  })
})
