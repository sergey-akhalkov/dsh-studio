import { join } from 'node:path'
import { CHANGE_NAME } from './command-parse.js'
import {
  cleanTransitionWorktreeCurrent,
  currentSpecDigest,
  declaresSkipSpecs,
  MAX_REVIEW_RECORD_BYTES,
  readWorkspaceFile,
} from './evidence.js'
import { defaultGit, type GitRunner } from './git.js'
import { verifyIntegrationCoverage } from './merge-authorization.js'
import { localRecordError } from './projection.js'
import { integrationConformanceLedgerDetail, readExpectedConformance } from './spec-conformance.js'

/**
 * The agent archive conformance gate: the current integration PASS must carry
 * an all-`met` conformance ledger covering the frozen delta specs' expected IDs,
 * and the record must bind the current plan and worktree digest. Older records
 * without a ledger are refused with the fresh-review remedy; archived history
 * and the user-clicked archive override stay untouched.
 */

export interface IntegrationConformanceInput {
  readonly workspace: string
  readonly change: string
  readonly runGit?: GitRunner
}

export type IntegrationConformanceStatus =
  | { readonly ok: true }
  | { readonly ok: false; readonly detail: string }

export function integrationRecordPath(change: string): string {
  return `.dsh/workflows/records/integration-review/${change}/integration.json`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function integrationConformanceStatus(
  input: IntegrationConformanceInput,
): Promise<IntegrationConformanceStatus> {
  const runGit = input.runGit ?? defaultGit
  const { workspace, change } = input
  if (!CHANGE_NAME.test(change)) {
    return { ok: false, detail: `"${change.slice(0, 60)}" is not a valid change name` }
  }
  const changeDir = join(workspace, 'openspec', 'changes', change)
  const skipSpecs = await declaresSkipSpecs(changeDir)
  const derived = await readExpectedConformance(changeDir, { skipSpecs })
  if (!derived.ok) {
    return {
      ok: false,
      detail: `the delta specs' conformance IDs cannot be derived: ${derived.error}; fix the spec headings and run a fresh integration review`,
    }
  }
  const path = integrationRecordPath(change)
  const read = await readWorkspaceFile(workspace, path, MAX_REVIEW_RECORD_BYTES)
  if (read === undefined) {
    return {
      ok: false,
      detail: `the current integration-review PASS is missing or unreadable at ${path}`,
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(read.text)
  } catch {
    return {
      ok: false,
      detail: `the integration-review record at ${path} is not valid JSON; run a fresh integration review`,
    }
  }
  if (!isRecord(parsed)) {
    return {
      ok: false,
      detail: `the integration-review record at ${path} is not a JSON object; run a fresh integration review`,
    }
  }
  const invalid = localRecordError(parsed)
  if (invalid !== undefined) {
    return {
      ok: false,
      detail: `the integration-review record is invalid (${invalid}); run a fresh integration review`,
    }
  }
  if (
    parsed.rule !== 'integration-review' ||
    parsed.change !== change ||
    parsed.phase !== 'integration' ||
    parsed.scope !== 'whole'
  ) {
    return {
      ok: false,
      detail:
        'the integration-review record is not this change’s whole-scope integration verdict; run a fresh integration review',
    }
  }
  if (parsed.verdict !== 'PASS') {
    return {
      ok: false,
      detail:
        parsed.verdict === 'FINDINGS'
          ? 'the current integration-review verdict is FINDINGS with an unresolved conformance obligation; repair the findings and run a fresh integration review'
          : `the current integration-review verdict is ${String(parsed.verdict)}, not PASS; run a fresh integration review`,
    }
  }
  const ledgerError = integrationConformanceLedgerDetail(parsed, derived.expected)
  if (ledgerError !== undefined) {
    return {
      ok: false,
      detail: ledgerError,
    }
  }
  const coverage = await verifyIntegrationCoverage({ workspace, change, runGit })
  if (!coverage.ok) {
    return {
      ok: false,
      detail: `the integration-review PASS is stale for the current plan or worktree: ${coverage.detail ?? 'the reviewed evidence is not current'}`,
    }
  }
  if (coverage.cleanTransition) {
    const currentDigest = await currentSpecDigest(workspace, change)
    const worktreeCurrent = await cleanTransitionWorktreeCurrent(
      workspace,
      change,
      currentDigest,
      parsed,
      runGit,
    )
    if (!worktreeCurrent) {
      return {
        ok: false,
        detail:
          'the integration-review PASS is stale for the current plan or worktree: the worktree carries changes after the clean base update',
      }
    }
  }
  return { ok: true }
}

/** The fresh-review remedy named by every conformance archive refusal. */
export function integrationFreshReviewRemedy(change: string): string {
  return `run workflows(action: "start", definitionId: "integration-review", change: "${change}") and wait for its PASS`
}
