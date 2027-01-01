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

function blockedReport(): Record<string, unknown> {
  const checks = requiredChecks().map((check, index) =>
    index === 0 ? { ...check, status: 'blocked' } : check,
  )
  return {
    kind: 'hindsight-windows-acceptance',
    result: 'blocked',
    checks,
    summary: {
      passed: REQUIRED_LIVE_CHECKS.length - 1,
      failed: 0,
      blocked: 1,
      total: REQUIRED_LIVE_CHECKS.length,
    },
  }
}
describe('Hindsight acceptance release gate', () => {
  it('allows repositories without a tracked Hindsight acceptance report', () => {
    expect(verifyHindsightAcceptance(workspace())).toMatchObject({ ok: true, reports: [] })
  })

  it('treats a missing acceptance report by channel', () => {
    const alpha = workspace()
    writeFileSync(join(alpha, 'package.json'), JSON.stringify({ version: '11.1.0-alpha.1' }))
    expect(verifyHindsightAcceptance(alpha)).toMatchObject({ ok: true, reports: [], interim: true })
    for (const version of ['11.1.0-rc.1', '11.1.0']) {
      const root = workspace()
      writeFileSync(join(root, 'package.json'), JSON.stringify({ version }))
      expect(verifyHindsightAcceptance(root)).toMatchObject({ ok: false, reports: [] })
    }
  })

  it('blocks a blocked, failed or malformed report for this change', () => {
    for (const report of [
      blockedReport(),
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

  it('allows a blocked report for alpha or an owner-requested interim rc, never stable or failed rc', () => {
    const commitVersion = (root: string, version: string): void => {
      writeFileSync(join(root, 'package.json'), JSON.stringify({ version }), 'utf8')
    }
    const commitRepo = (root: string, version: string, trailer?: string): void => {
      writeFileSync(join(root, 'package.json'), JSON.stringify({ version }), 'utf8')
      execFileSync('git', ['init', '--initial-branch=main'], { cwd: root, stdio: 'ignore' })
      execFileSync('git', ['add', '.'], { cwd: root, stdio: 'ignore' })
      const args = [
        '-c',
        'user.name=Acceptance Test',
        '-c',
        'user.email=acceptance@example.invalid',
        'commit',
        '-m',
        `release: v${version}`,
      ]
      if (trailer !== undefined) args.push('-m', trailer)
      execFileSync('git', args, { cwd: root, stdio: 'ignore' })
    }
    const blocked = blockedReport()

    const alpha = workspace()
    writeReport(alpha, blocked)
    commitVersion(alpha, '11.1.0-alpha.1')
    expect(verifyHindsightAcceptance(alpha)).toMatchObject({ ok: true, interim: true })

    const alphaMalformed = workspace()
    writeReport(alphaMalformed, '{broken')
    commitVersion(alphaMalformed, '11.1.0-alpha.2')
    expect(verifyHindsightAcceptance(alphaMalformed)).toMatchObject({ ok: true, interim: true })

    const rc = workspace()
    writeReport(rc, blocked)
    commitRepo(rc, '11.1.0-rc.1')
    expect(verifyHindsightAcceptance(rc)).toMatchObject({ ok: false })

    const rcWithOwnerException = workspace()
    writeReport(rcWithOwnerException, blocked)
    commitRepo(rcWithOwnerException, '11.1.0-rc.1', 'Hindsight-Interim-Release: owner-requested')
    expect(verifyHindsightAcceptance(rcWithOwnerException)).toMatchObject({
      ok: true,
      interim: true,
    })

    const rcWithFailedReport = workspace()
    writeReport(rcWithFailedReport, { ...passReport(), result: 'failed' })
    commitRepo(rcWithFailedReport, '11.1.0-rc.2', 'Hindsight-Interim-Release: owner-requested')
    expect(verifyHindsightAcceptance(rcWithFailedReport)).toMatchObject({ ok: false })

    const rcWithBlockedButFailedSummary = workspace()
    writeReport(rcWithBlockedButFailedSummary, {
      ...blockedReport(),
      summary: {
        passed: REQUIRED_LIVE_CHECKS.length - 1,
        failed: 1,
        blocked: 1,
        total: REQUIRED_LIVE_CHECKS.length,
      },
    })
    commitRepo(
      rcWithBlockedButFailedSummary,
      '11.1.0-rc.3',
      'Hindsight-Interim-Release: owner-requested',
    )
    expect(verifyHindsightAcceptance(rcWithBlockedButFailedSummary)).toMatchObject({ ok: false })

    const stable = workspace()
    writeReport(stable, blocked)
    commitRepo(stable, '11.1.0', 'Hindsight-Interim-Release: owner-requested')
    expect(verifyHindsightAcceptance(stable)).toMatchObject({ ok: false })

    const malformedWithOwnerException = workspace()
    writeReport(malformedWithOwnerException, '{broken')
    commitRepo(
      malformedWithOwnerException,
      '11.1.0-rc.4',
      'Hindsight-Interim-Release: owner-requested',
    )
    expect(verifyHindsightAcceptance(malformedWithOwnerException)).toMatchObject({ ok: false })
  })
  it('rejects structurally invalid or failed blocked reports even with the owner-requested trailer', () => {
    const runCase = (report: Record<string, unknown> | string): void => {
      const root = workspace()
      writeReport(root, report)
      writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '11.1.0-rc.9' }), 'utf8')
      execFileSync('git', ['init', '--initial-branch=main'], { cwd: root, stdio: 'ignore' })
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
          'release: v11.1.0-rc.9',
          '-m',
          'Hindsight-Interim-Release: owner-requested',
        ],
        { cwd: root, stdio: 'ignore' },
      )
      expect(verifyHindsightAcceptance(root), JSON.stringify(report)).toMatchObject({
        ok: false,
      })
    }
    const failedCheck = blockedReport()
    const failedChecks = failedCheck.checks as Array<Record<string, unknown>>
    failedChecks[0] = { ...failedChecks[0], status: 'failed' }
    const missingRequired = blockedReport()
    const missingRequiredChecks = missingRequired.checks as Array<Record<string, unknown>>
    delete missingRequiredChecks[0]?.required

    for (const report of [
      { ...blockedReport(), kind: 'other-tool' },
      { ...blockedReport(), checks: [] },
      failedCheck,
      missingRequired,
      { ...blockedReport(), summary: { passed: 0, failed: 0, blocked: 0, total: 0 } },
      { ...blockedReport(), summary: { passed: 0, failed: 0, blocked: 1, total: 1 } },
      {
        ...blockedReport(),
        summary: {
          passed: REQUIRED_LIVE_CHECKS.length - 1,
          failed: 1,
          blocked: 1,
          total: REQUIRED_LIVE_CHECKS.length,
        },
      },
      { ...passReport(), result: 'blocked' },
      '{broken',
    ]) {
      runCase(report)
    }
  })

  it('checks all active and archived reports before allowing an interim rc', () => {
    const commitRepo = (root: string): void => {
      writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '11.1.0-rc.9' }), 'utf8')
      execFileSync('git', ['init', '--initial-branch=main'], { cwd: root, stdio: 'ignore' })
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
          'release: v11.1.0-rc.9',
          '-m',
          'Hindsight-Interim-Release: owner-requested',
        ],
        { cwd: root, stdio: 'ignore' },
      )
    }
    const activeBlockedArchiveFailed = workspace()
    writeReport(activeBlockedArchiveFailed, blockedReport())
    writeReport(activeBlockedArchiveFailed, { ...passReport(), result: 'failed' }, true)
    commitRepo(activeBlockedArchiveFailed)
    expect(verifyHindsightAcceptance(activeBlockedArchiveFailed)).toMatchObject({ ok: false })

    const activeFailedArchiveBlocked = workspace()
    writeReport(activeFailedArchiveBlocked, { ...passReport(), result: 'failed' })
    writeReport(activeFailedArchiveBlocked, blockedReport(), true)
    commitRepo(activeFailedArchiveBlocked)
    expect(verifyHindsightAcceptance(activeFailedArchiveBlocked)).toMatchObject({ ok: false })

    const activeBlockedArchiveMalformed = workspace()
    writeReport(activeBlockedArchiveMalformed, blockedReport())
    writeReport(activeBlockedArchiveMalformed, '{broken', true)
    commitRepo(activeBlockedArchiveMalformed)
    expect(verifyHindsightAcceptance(activeBlockedArchiveMalformed)).toMatchObject({ ok: false })

    const activePassArchiveBlocked = workspace()
    writeReport(activePassArchiveBlocked, passReport())
    writeReport(activePassArchiveBlocked, blockedReport(), true)
    commitRepo(activePassArchiveBlocked)
    expect(verifyHindsightAcceptance(activePassArchiveBlocked)).toMatchObject({
      ok: true,
      interim: true,
    })

    const activeBlockedArchivePass = workspace()
    writeReport(activeBlockedArchivePass, blockedReport())
    writeReport(activeBlockedArchivePass, passReport(), true)
    commitRepo(activeBlockedArchivePass)
    expect(verifyHindsightAcceptance(activeBlockedArchivePass)).toMatchObject({
      ok: true,
      interim: true,
    })
    const bothValidBlocked = workspace()
    writeReport(bothValidBlocked, blockedReport())
    writeReport(bothValidBlocked, blockedReport(), true)
    commitRepo(bothValidBlocked)
    expect(verifyHindsightAcceptance(bothValidBlocked)).toMatchObject({ ok: true, interim: true })
  })
  it('wires the gate before publication and before market generation', () => {
    const workflow = parse(
      readFileSync(
        join(import.meta.dirname, '..', '..', '.github', 'workflows', 'release.yml'),
        'utf8',
      ),
    ) as {
      jobs?: Record<string, { needs?: string | string[]; steps?: Array<{ run?: string }> }>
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
    expect(workflow.jobs?.publish?.needs).toEqual(['prepare', 'gate', 'validate'])
    const market = readFileSync(join(import.meta.dirname, '..', 'generate-market.ts'), 'utf8')
    expect(market).toContain('verifyHindsightAcceptance()')
  })
})
