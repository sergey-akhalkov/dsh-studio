import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { rootDir } from './lib/workspace.ts'

const CHANGE = 'rework-hindsight-cluster-memory'
const REPORT = ['reviews', 'acceptance', 'hindsight-windows.json'] as const

export interface HindsightAcceptanceGateResult {
  readonly ok: boolean
  readonly reports: readonly string[]
  readonly reason?: string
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
  for (const raw of report.checks) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return 'acceptance report contains an invalid check'
    }
    const check = raw as Record<string, unknown>
    if (check.required === false) continue
    if (check.status !== 'passed') {
      return `required acceptance check ${String(check.id ?? 'unknown')} is ${String(check.status ?? 'missing')}`
    }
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

/** Release gate: a blocked, failed, malformed or missing report for this change blocks publication. */
export function verifyHindsightAcceptance(root = rootDir): HindsightAcceptanceGateResult {
  const reports = hindsightAcceptanceReports(root)
  if (reports.length === 0) return { ok: true, reports }
  for (const path of reports) {
    const problem = validateReport(path)
    if (problem !== undefined) return { ok: false, reports, reason: `${path}: ${problem}` }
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
  console.log(
    `check-hindsight-acceptance: ${result.reports.length === 0 ? 'no acceptance report tracked' : result.reports.length === 1 ? 'verified pass report' : `${result.reports.length} verified pass reports`}`,
  )
  return 0
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main()
}
