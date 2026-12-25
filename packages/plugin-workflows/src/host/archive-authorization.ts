import { verifyAdoptionEvidence, verifySpecEligibility, verifyWholeSpecRecord } from './adoption.js'
import type { Definition } from './definitions.js'
import { readWorkspaceFile } from './evidence.js'
import { type ArchiveGateDecision, evaluateArchiveGate } from './gates.js'
import type { HostAuth } from './host-auth.js'
import {
  integrationConformanceStatus,
  integrationFreshReviewRemedy,
} from './integration-conformance.js'
import { taskReviewCoverage } from './parity.js'
import { pendingRollbackBlocks } from './publication-journal.js'
import { issueAdoptionReceipt, listReceipts } from './receipts.js'
import { hasTamperedRuns, listAuthenticatedRunsReporting } from './runs.js'
import { numberedTasks } from './tasks.js'

/**
 * The one archive decision for the agent pre-execute gate. The user-clicked
 * service does not call it: the click is the final authorization.
 */

export interface ArchiveEvidenceDeps {
  /** The host key; absent means no authenticated run or receipt can count. */
  readonly auth?: HostAuth
  /** The installed definitions, for the shipped task-review ownership. */
  readonly definitions: readonly Definition[]
}

/** The archive gate's decision with the evidence already read. */
export async function decideArchiveAuthorization(
  workspace: string,
  change: string,
  deps: ArchiveEvidenceDeps,
): Promise<ArchiveGateDecision> {
  const pending = pendingRollbackBlocks(workspace, change)
  if (!pending.ok) {
    return {
      kind: 'deny',
      reason: `the archive of "${change}" is refused: ${pending.reason}; complete rollback recovery before archiving`,
    }
  }
  const specRecord = await verifyWholeSpecRecord(workspace, change)
  // A spec-less change is eligible only while its marker (or a delta spec)
  // exists; the marker removal after PASS names it in the refusal.
  const specEligibility = await verifySpecEligibility(workspace, change)
  const taskReviewOwned = deps.definitions.some(
    (definition) => definition.id === 'task-review' && definition.settings.gateOwnership === 'own',
  )
  const coverage = taskReviewOwned ? taskReviewCoverage(workspace, change) : undefined
  let runs: Awaited<ReturnType<typeof listAuthenticatedRunsReporting>> | undefined
  if (deps.auth !== undefined) {
    runs = await listAuthenticatedRunsReporting(workspace, deps.auth)
    if (!runs.complete) {
      return {
        kind: 'deny',
        reason: `the archive of "${change}" is refused: the workflow run history could not be read completely; retry after the store is readable`,
      }
    }
  }
  // The required integration review once the plan is complete and non-empty:
  // its PASS must carry an all-met conformance ledger for the current plan and
  // worktree. This gate is independent of openspec/review-approval.json; the
  // click archive below never reaches here.
  let integrationReview: { readonly ok: boolean; readonly text?: string } | undefined
  try {
    const plan = await readWorkspaceFile(workspace, `openspec/changes/${change}/tasks.md`)
    const tasks = plan === undefined ? [] : numberedTasks(plan.text)
    if (tasks.length > 0 && tasks.every((task) => task.checked)) {
      const conformance = await integrationConformanceStatus({ workspace, change })
      integrationReview = conformance.ok
        ? { ok: true }
        : {
            ok: false,
            text: `the task list is complete and ${conformance.detail}${conformance.freshReview === false ? '' : `; ${integrationFreshReviewRemedy(change)}`}`,
          }
    }
  } catch {
    // An unreadable plan keeps the existing gate behavior for incomplete plans.
  }
  return evaluateArchiveGate({
    change,
    tamperedRuns: deps.auth === undefined ? false : await hasTamperedRuns(workspace, deps.auth),
    runs: deps.auth === undefined ? [] : (runs?.runs ?? []),
    receipts: deps.auth === undefined ? [] : await listReceipts(workspace, deps.auth),
    specRecord,
    specEligibility,
    ...(coverage === undefined
      ? {}
      : {
          taskReview: {
            ok: coverage.ok,
            ...(coverage.gaps.length === 0 ? {} : { text: coverage.gaps.join('; ') }),
          },
        }),
    ...(integrationReview === undefined ? {} : { integrationReview }),
  })
}

/** The host service a feature plugin reads as `workflowsArchiveGate`. */
export interface WorkflowsArchiveGateService {
  authorizeAndCheck(
    workspace: string,
    change: string,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>
}

export type ArchiveAuthorizationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string }

function bounded(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.slice(0, 300)
}

/**
 * The click is the final authorization: verify the change artifacts and the
 * current whole-spec PASS, then write the host-signed adoption receipt for the
 * click. The agent command path still applies the full archive gate, but a stuck
 * review run or a pending task approval can no longer block the user's explicit
 * click.
 */
export async function authorizeUserArchive(
  workspace: string,
  change: string,
  auth: HostAuth,
  now?: number,
): Promise<ArchiveAuthorizationResult> {
  const verified = await verifyAdoptionEvidence(workspace, change)
  if (!verified.ok) return verified
  try {
    await issueAdoptionReceipt(workspace, change, verified.digest, auth, now)
  } catch (error) {
    return {
      ok: false,
      reason: `the archive authorization receipt could not be written: ${bounded(error)}`,
    }
  }
  return { ok: true }
}
