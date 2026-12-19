import { pendingRollbackBlocks } from './publication-journal.js';
import { verifyAdoptionEvidence, verifySpecEligibility, verifyWholeSpecRecord } from './adoption.js';
import { evaluateArchiveGate } from './gates.js';
import { taskReviewCoverage } from './parity.js';
import { issueAdoptionReceipt, listReceipts } from './receipts.js';
import { hasTamperedRuns, listAuthenticatedRunsReporting } from './runs.js';
/** The archive gate's decision with the evidence already read. */
export async function decideArchiveAuthorization(workspace, change, deps) {
    const pending = pendingRollbackBlocks(workspace, change);
    if (!pending.ok) {
        return {
            kind: 'deny',
            reason: `the archive of "${change}" is refused: ${pending.reason}; complete rollback recovery before archiving`,
        };
    }
    const specRecord = await verifyWholeSpecRecord(workspace, change);
    // A spec-less change is eligible only while its marker (or a delta spec)
    // exists; the marker removal after PASS names it in the refusal.
    const specEligibility = await verifySpecEligibility(workspace, change);
    const taskReviewOwned = deps.definitions.some((definition) => definition.id === 'task-review' && definition.settings.gateOwnership === 'own');
    const coverage = taskReviewOwned ? taskReviewCoverage(workspace, change) : undefined;
    let runs;
    if (deps.auth !== undefined) {
        runs = await listAuthenticatedRunsReporting(workspace, deps.auth);
        if (!runs.complete) {
            return {
                kind: 'deny',
                reason: `the archive of "${change}" is refused: the workflow run history could not be read completely; retry after the store is readable`,
            };
        }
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
    });
}
function bounded(error) {
    const message = error instanceof Error ? error.message : String(error);
    return message.slice(0, 300);
}
/**
 * The click is the final authorization: verify the change artifacts and the
 * current whole-spec PASS, then write the host-signed adoption receipt for the
 * click. The agent command path still applies the full archive gate, but a stuck
 * review run or a pending task approval can no longer block the user's explicit
 * click.
 */
export async function authorizeUserArchive(workspace, change, auth, now) {
    const verified = await verifyAdoptionEvidence(workspace, change);
    if (!verified.ok)
        return verified;
    try {
        await issueAdoptionReceipt(workspace, change, verified.digest, auth, now);
    }
    catch (error) {
        return {
            ok: false,
            reason: `the archive authorization receipt could not be written: ${bounded(error)}`,
        };
    }
    return { ok: true };
}
