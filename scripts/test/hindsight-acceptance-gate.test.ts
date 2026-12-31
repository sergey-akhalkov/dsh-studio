import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { verifyHindsightAcceptance } from '../check-hindsight-acceptance.ts'
import { REQUIRED_LIVE_CHECKS } from '../lib/hindsight-acceptance-contract.ts'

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

function requiredChecks(): Array<Record<string, unknown>> {
  return REQUIRED_LIVE_CHECKS.map(([id]) => ({
    id,
    required: true,
    status: 'passed',
    ...(id === 'settings-owner-flow'
      ? {
          details: {
            ownerCeremony: {
              kind: 'interactive-webauthn',
              registration: 'completed',
              verification: 'owner-approval-broker',
              assertionsApproved: 5,
              operations: [
                'hindsight.initialize',
                'hindsight.credential.write',
                'hindsight.settings.update',
              ],
            },
          },
        }
      : {}),
    ...(id === 'two-voter-failover-return'
      ? {
          details: {
            failoverEvidence: {
              peerTransport: {
                kind: 'authenticated-peer-rpc',
                exercised: true,
                pcCount: 2,
                remoteRequests: 4,
              },
              crossPcRemovalAutomated: true,
              restoreBeforeServingVerified: true,
              yieldingVerified: true,
            },
          },
        }
      : {}),
  }))
}

function passReport(): Record<string, unknown> {
  return {
    kind: 'hindsight-windows-acceptance',
    result: 'pass',
    checks: [...requiredChecks(), { id: 'optional-skip', required: false, status: 'blocked' }],
    summary: {
      passed: REQUIRED_LIVE_CHECKS.length,
      failed: 0,
      blocked: 0,
      total: REQUIRED_LIVE_CHECKS.length,
    },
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

  it('rejects a stub pass without interactive owner ceremony or real peer transport evidence', () => {
    const reportWith = (
      mutate: (checks: Array<Record<string, unknown>>) => void,
    ): Record<string, unknown> => {
      const report = passReport()
      mutate(report.checks as Array<Record<string, unknown>>)
      return report
    }

    const ownerWithoutCeremony = workspace()
    writeReport(
      ownerWithoutCeremony,
      reportWith((checks) => {
        const owner = checks.find((check) => check.id === 'settings-owner-flow')
        if (owner !== undefined) delete owner.details
      }),
    )
    expect(verifyHindsightAcceptance(ownerWithoutCeremony)).toMatchObject({ ok: false })
    expect(verifyHindsightAcceptance(ownerWithoutCeremony).reason).toContain(
      'settings-owner-flow has no verified interactive WebAuthn owner ceremony evidence',
    )

    const ownerWithOldFake = workspace()
    writeReport(
      ownerWithOldFake,
      reportWith((checks) => {
        const owner = checks.find((check) => check.id === 'settings-owner-flow')
        if (owner !== undefined) {
          owner.details = {
            ownerApprovalOperations: [
              'hindsight.initialize',
              'hindsight.credential.write',
              'hindsight.settings.update',
            ],
            ownerCeremony: {
              kind: 'in-process-broker',
              registration: 'completed',
              verification: 'acceptance-owner://',
              assertionsApproved: 5,
              operations: [
                'hindsight.initialize',
                'hindsight.credential.write',
                'hindsight.settings.update',
              ],
            },
          }
        }
      }),
    )
    expect(verifyHindsightAcceptance(ownerWithOldFake)).toMatchObject({ ok: false })

    const simulatedFailover = workspace()
    writeReport(
      simulatedFailover,
      reportWith((checks) => {
        const failover = checks.find((check) => check.id === 'two-voter-failover-return')
        if (failover !== undefined) {
          failover.details = {
            pcCount: 2,
            implementation: 'ClusterPluginService+CapabilityFailoverController',
            restoreBeforeServingVerified: true,
            yieldingVerified: true,
            crossPcRemovalAutomated: false,
          }
        }
      }),
    )
    expect(verifyHindsightAcceptance(simulatedFailover)).toMatchObject({ ok: false })
    expect(verifyHindsightAcceptance(simulatedFailover).reason).toContain(
      'two-voter-failover-return has no authenticated remote peer transport evidence',
    )

    const missingRequired = workspace()
    writeReport(
      missingRequired,
      reportWith((checks) => {
        const index = checks.findIndex((check) => check.id === 'two-voter-failover-return')
        if (index >= 0) checks.splice(index, 1)
      }),
    )
    expect(verifyHindsightAcceptance(missingRequired)).toMatchObject({ ok: false })
    expect(verifyHindsightAcceptance(missingRequired).reason).toContain(
      'two-voter-failover-return is missing or not passed',
    )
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
