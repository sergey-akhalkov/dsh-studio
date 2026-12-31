import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  hindsightCheckEvidenceProblem,
  REQUIRED_LIVE_CHECKS,
} from './lib/hindsight-acceptance-contract.ts'
import { type ReleaseChannel, releaseChannel } from './lib/release-channel.ts'
import { rootDir } from './lib/workspace.ts'

const CHANGE = 'rework-hindsight-cluster-memory'
const REPORT = ['reviews', 'acceptance', 'hindsight-windows.json'] as const

export interface HindsightAcceptanceGateResult {
  readonly ok: boolean
  readonly reports: readonly string[]
  readonly reason?: string
  readonly interim?: boolean
}

function reportForChange(root: string, changeDir: string): string {
  return join(root, 'openspec', 'changes', changeDir, ...REPORT)
}

/** Locate the active or archived acceptance report for this change. */
export function hindsightAcceptanceReports(root = rootDir): string[] {
  const reports = [reportForChange(root, CHANGE)]
  const archiveRoot = join(root, 'openspec', 'changes', 'archive')
  if (existsSync(archiveRoot)) {
    for (const entry of readdirSync(archiveRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.endsWith(`-${CHANGE}`)) {
        reports.push(reportForChange(root, join('archive', entry.name)))
      }
    }
  }
  return reports.filter((path) => existsSync(path))
}

function validateReport(path: string): string | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
  } catch {
    return 'acceptance report is not valid JSON'
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return 'acceptance report must be an object'
  }
  const report = parsed as Record<string, unknown>
  if (report.kind !== 'hindsight-windows-acceptance') {
    return 'acceptance report has the wrong kind'
  }
  if (report.result !== 'pass') {
    return `acceptance result is ${String(report.result ?? 'missing')}; it must be pass`
  }
  if (!Array.isArray(report.checks)) return 'acceptance report has no checks'
  const passedRequired = new Map<string, Record<string, unknown>>()
  for (const raw of report.checks) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return 'acceptance report contains an invalid check'
    }
    const check = raw as Record<string, unknown>
    if (check.required === false) continue
    if (check.status !== 'passed') {
      return `required acceptance check ${String(check.id ?? 'unknown')} is ${String(check.status ?? 'missing')}`
    }
    passedRequired.set(typeof check.id === 'string' ? check.id : 'unknown', check)
  }
  for (const [id] of REQUIRED_LIVE_CHECKS) {
    if (!passedRequired.has(id)) return `required acceptance check ${id} is missing or not passed`
  }
  for (const check of passedRequired.values()) {
    const problem = hindsightCheckEvidenceProblem(check)
    if (problem !== undefined) return problem
  }
  const summary = report.summary
  if (typeof summary === 'object' && summary !== null && !Array.isArray(summary)) {
    const counts = summary as Record<string, unknown>
    if (counts.failed !== 0 || counts.blocked !== 0) {
      return 'acceptance summary has failed or blocked checks'
    }
  }
  return undefined
}

function acceptanceChannel(root: string): ReleaseChannel {
  try {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      version?: unknown
    }
    return typeof manifest.version === 'string' ? releaseChannel(manifest.version) : 'invalid'
  } catch {
    return 'invalid'
  }
}

/**
 * Owner-requested interim RC: explicit trailer plus an rc version allows
 * publishing while Hindsight still uses the old flow. Stable, failed or
 * malformed reports and unmarked rc commits stay blocked.
 */
export function isOwnerRequestedInterimRc(root = rootDir): boolean {
  if (acceptanceChannel(root) !== 'rc') return false
  try {
    const message = execFileSync('git', ['show', '-s', '--format=%B', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    })
    return /^Hindsight-Interim-Release:\s*owner-requested\s*$/imu.test(message)
  } catch {
    return false
  }
}

function blockedReportProblem(path: string): string | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
  } catch {
    return 'blocked report is not valid JSON'
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return 'blocked report must be an object'
  }
  const report = parsed as Record<string, unknown>
  if (report.kind !== 'hindsight-windows-acceptance') return 'blocked report has the wrong kind'
  if (report.result !== 'blocked') return 'acceptance result is not blocked'
  if (!Array.isArray(report.checks) || report.checks.length === 0) {
    return 'blocked report has no checks'
  }
  let passed = 0
  let blocked = 0
  for (const raw of report.checks) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return 'blocked report contains an invalid check'
    }
    const check = raw as Record<string, unknown>
    if (typeof check.id !== 'string' || check.id === '') {
      return 'blocked report contains a check without an id'
    }
    if (typeof check.required !== 'boolean') {
      return `blocked report check ${check.id} has no required flag`
    }
    if (check.status === 'passed') {
      passed += 1
      const problem = hindsightCheckEvidenceProblem(check)
      if (problem !== undefined) return problem
    } else if (check.status === 'blocked') {
      blocked += 1
    } else {
      return `blocked report check ${check.id} is ${String(check.status ?? 'missing')}, not passed or blocked`
    }
  }
  if (blocked === 0) return 'blocked report has no blocked checks'
  const summary = report.summary
  if (typeof summary !== 'object' || summary === null || Array.isArray(summary)) {
    return 'blocked report has no summary'
  }
  const counts = summary as Record<string, unknown>
  for (const key of ['passed', 'failed', 'blocked', 'total'] as const) {
    const value = counts[key]
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      return `blocked report summary ${key} is invalid`
    }
  }
  if (counts.failed !== 0) return 'blocked report summary has failed checks'
  if (
    counts.passed !== passed ||
    counts.blocked !== blocked ||
    counts.total !== report.checks.length
  ) {
    return 'blocked report summary does not match checks'
  }
  return undefined
}

/**
 * Release gate: alpha test releases and owner-requested interim RCs may publish
 * with a blocked report; stable and ordinary RC releases stay blocked.
 */
export function verifyHindsightAcceptance(root = rootDir): HindsightAcceptanceGateResult {
  const reports = hindsightAcceptanceReports(root)
  const channel = acceptanceChannel(root)
  if (reports.length === 0) {
    if (channel === 'alpha') {
      return {
        ok: true,
        reports,
        interim: true,
        reason: 'no acceptance report tracked; alpha test release',
      }
    }
    if (channel === 'rc' || channel === 'stable') {
      return { ok: false, reports, reason: 'no Hindsight acceptance report is tracked' }
    }
    return { ok: true, reports }
  }
  const interimReasons: string[] = []
  const problems: string[] = []
  const interimRc = channel === 'rc' && isOwnerRequestedInterimRc(root)
  for (const path of reports) {
    const problem = validateReport(path)
    if (problem === undefined) continue
    if (channel === 'alpha') {
      interimReasons.push(`${path}: ${problem}; alpha test release`)
      continue
    }
    if (interimRc) {
      const blockedProblem = blockedReportProblem(path)
      if (blockedProblem === undefined) {
        interimReasons.push(`${path}: ${problem}; owner-requested interim test RC`)
      } else {
        problems.push(
          `${path}: ${problem} (interim RC requires a structurally valid blocked report: ${blockedProblem})`,
        )
      }
      continue
    }
    problems.push(`${path}: ${problem}`)
  }
  if (problems.length > 0) return { ok: false, reports, reason: problems.join('; ') }
  if (interimReasons.length > 0) {
    return { ok: true, reports, interim: true, reason: interimReasons.join('; ') }
  }
  return { ok: true, reports }
}
function main(): number {
  const result = verifyHindsightAcceptance()
  if (!result.ok) {
    console.error(
      `check-hindsight-acceptance: BLOCKED ${result.reason ?? 'acceptance is not verified'}`,
    )
    return 1
  }
  if (result.interim === true) {
    console.warn(
      `check-hindsight-acceptance: INTERIM RELEASE ALLOWED (not an acceptance PASS): ${result.reason ?? 'blocked report'}`,
    )
    console.log('check-hindsight-acceptance: interim prerelease permitted with a blocked report')
    return 0
  }
  console.log(
    `check-hindsight-acceptance: ${result.reports.length === 0 ? 'no acceptance report tracked' : result.reports.length === 1 ? 'verified pass report' : `${result.reports.length} verified pass reports`}`,
  )
  return 0
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main()
}
