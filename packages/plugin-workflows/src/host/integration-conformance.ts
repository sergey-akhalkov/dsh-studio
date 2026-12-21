import { join } from 'node:path'
import { CHANGE_NAME } from './command-parse.js'
import {
  declaresSkipSpecs,
  MAX_REVIEW_RECORD_BYTES,
  readWorkspaceFile,
  verifyEvidence,
} from './evidence.js'
import { defaultGit, type GitRunner } from './git.js'
import { localRecordError } from './projection.js'
import {
  conformanceLedgerError,
  type ReviewConformanceRow,
  readExpectedConformance,
} from './spec-conformance.js'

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
  if (parsed.conformance === undefined) {
    return {
      ok: false,
      detail:
        'the current integration-review PASS predates the conformance ledger and needs a fresh integration review',
    }
  }
  const ledgerError = conformanceLedgerError(
    parsed.conformance,
    parsed.findings as readonly { readonly class?: unknown; readonly conformanceId?: unknown }[],
    'PASS',
  )
  if (ledgerError !== undefined) {
    return {
      ok: false,
      detail: `the integration-review PASS conformance ledger is invalid (${ledgerError}); run a fresh integration review`,
    }
  }
  const rows = parsed.conformance as readonly ReviewConformanceRow[]
  const expectedIds = derived.expected.ids
  const seen = new Set(rows.map((row) => row.id))
  const missing = expectedIds.filter((id) => !seen.has(id))
  const unknown = rows.map((row) => row.id).filter((id) => !expectedIds.includes(id))
  const gaps = rows.filter((row) => row.status !== 'met').map((row) => row.id)
  if (gaps.length > 0) {
    return {
      ok: false,
      detail: `the integration-review PASS conformance ledger has unresolved conformance gap(s): ${gaps.slice(0, 5).join(', ')}${gaps.length > 5 ? '…' : ''}; repair the gaps and run a fresh integration review`,
    }
  }
  if (missing.length > 0 || unknown.length > 0) {
    const parts: string[] = []
    if (missing.length > 0) {
      parts.push(`missing ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}`)
    }
    if (unknown.length > 0) {
      parts.push(`unknown ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? '…' : ''}`)
    }
    return {
      ok: false,
      detail: `the integration-review PASS conformance ledger does not match the current expected IDs (${parts.join('; ')}); run a fresh integration review`,
    }
  }
  const current = await verifyEvidence(
    {
      kind: 'record',
      rule: 'integration-review',
      change: '{name}',
      phase: 'integration',
      scope: 'whole',
      verdict: 'PASS',
      digest: 'current-worktree',
      path,
    },
    { workspace, values: { name: change }, runGit },
  )
  if (!current.ok) {
    return {
      ok: false,
      detail: `the integration-review PASS is stale for the current plan or worktree: ${current.failure.detail}`,
    }
  }
  return { ok: true }
}

/** The fresh-review remedy named by every conformance archive refusal. */
export function integrationFreshReviewRemedy(change: string): string {
  return `run workflows(action: "start", definitionId: "integration-review", change: "${change}") and wait for its PASS`
}
