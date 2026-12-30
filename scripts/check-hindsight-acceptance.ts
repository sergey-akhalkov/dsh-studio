import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  hindsightCheckEvidenceProblem,
  REQUIRED_LIVE_CHECKS,
} from './lib/hindsight-acceptance-contract.ts'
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

/**
 * Owner-requested interim test RC: explicit trailer plus an rc version allows
 * publishing despite a blocked report. Stable releases and untagged rc commits
 * stay blocked; this is never an acceptance PASS.
 */
export function isOwnerInterimRc(root = rootDir): boolean {
  try {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      version?: unknown
    }
    if (typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+-rc\d+$/u.test(manifest.version)) {
      return false
    }
    const message = execFileSync('git', ['show', '-s', '--format=%B', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    })
    return /^Hindsight-Interim-Release:\s*owner-requested\s*$/imu.test(message)
  } catch {
    return false
  }
}

/** Release gate: a blocked, failed, malformed or missing report for this change blocks publication. */
export function verifyHindsightAcceptance(root = rootDir): HindsightAcceptanceGateResult {
  const reports = hindsightAcceptanceReports(root)
  if (reports.length === 0) return { ok: true, reports }
  for (const path of reports) {
    const problem = validateReport(path)
    if (problem !== undefined) {
      if (isOwnerInterimRc(root)) {
        return {
          ok: true,
          reports,
          interim: true,
          reason: `${path}: ${problem}; owner-requested interim test RC`,
        }
      }
      return { ok: false, reports, reason: `${path}: ${problem}` }
    }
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
      `check-hindsight-acceptance: INTERIM RC ALLOWED (not an acceptance PASS): ${result.reason ?? 'blocked report'}`,
    )
    console.log('check-hindsight-acceptance: interim RC release permitted with a blocked report')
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
