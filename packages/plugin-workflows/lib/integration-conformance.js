import { join } from 'node:path';
import { CHANGE_NAME } from './command-parse.js';
import { cleanTransitionWorktreeCurrent, currentSpecDigest, declaresSkipSpecs, MAX_REVIEW_RECORD_BYTES, readWorkspaceFile, } from './evidence.js';
import { defaultGit } from './git.js';
import { verifyIntegrationCoverage } from './merge-authorization.js';
import { localRecordError } from './projection.js';
import { FINDINGS_REPAIR_GUIDANCE } from './review-guidance.js';
import { integrationConformanceLedgerDetail, readExpectedConformance } from './spec-conformance.js';
export function integrationRecordPath(change) {
    return `.dsh/workflows/records/integration-review/${change}/integration.json`;
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function findingsRefusalDetail(record) {
    const findings = Array.isArray(record.findings) ? record.findings : [];
    const rows = Array.isArray(record.conformance) ? record.conformance : [];
    const conformanceGap = rows.some((row) => isRecord(row) && row.status !== 'met') ||
        findings.some((finding) => isRecord(finding) &&
            (finding.class === 'spec-conformance' ||
                (typeof finding.conformanceId === 'string' && finding.conformanceId.trim() !== '') ||
                finding.blockingConformance === true));
    const p0 = findings.some((finding) => isRecord(finding) && finding.severity === 'P0');
    if (!conformanceGap && !p0) {
        return `the current integration-review verdict is FINDINGS with only non-blocking P1 observations and no blocking conformance gap; it remains unapproved until a fresh integration review; ${FINDINGS_REPAIR_GUIDANCE}`;
    }
    const blockers = [
        ...(p0 ? ['reproduced P0 blockers'] : []),
        ...(conformanceGap ? ['blocking conformance gaps'] : []),
    ].join(' and ');
    return `the current integration-review verdict is FINDINGS with ${blockers}; ${FINDINGS_REPAIR_GUIDANCE}; run a fresh integration review`;
}
export async function integrationConformanceStatus(input) {
    const runGit = input.runGit ?? defaultGit;
    const { workspace, change } = input;
    if (!CHANGE_NAME.test(change)) {
        return { ok: false, detail: `"${change.slice(0, 60)}" is not a valid change name` };
    }
    const changeDir = join(workspace, 'openspec', 'changes', change);
    const skipSpecs = await declaresSkipSpecs(changeDir);
    const derived = await readExpectedConformance(changeDir, { skipSpecs });
    if (!derived.ok) {
        return {
            ok: false,
            detail: `the delta specs' conformance IDs cannot be derived: ${derived.error}; fix the spec headings and run a fresh integration review`,
        };
    }
    const path = integrationRecordPath(change);
    const read = await readWorkspaceFile(workspace, path, MAX_REVIEW_RECORD_BYTES);
    if (read === undefined) {
        return {
            ok: false,
            detail: `the current integration-review PASS is missing or unreadable at ${path}`,
        };
    }
    let parsed;
    try {
        parsed = JSON.parse(read.text);
    }
    catch {
        return {
            ok: false,
            detail: `the integration-review record at ${path} is not valid JSON; run a fresh integration review`,
        };
    }
    if (!isRecord(parsed)) {
        return {
            ok: false,
            detail: `the integration-review record at ${path} is not a JSON object; run a fresh integration review`,
        };
    }
    const invalid = localRecordError(parsed);
    if (invalid !== undefined) {
        return {
            ok: false,
            detail: `the integration-review record is invalid (${invalid}); run a fresh integration review`,
        };
    }
    if (parsed.rule !== 'integration-review' ||
        parsed.change !== change ||
        parsed.phase !== 'integration' ||
        parsed.scope !== 'whole') {
        return {
            ok: false,
            detail: 'the integration-review record is not this change’s whole-scope integration verdict; run a fresh integration review',
        };
    }
    if (parsed.verdict !== 'PASS') {
        return {
            ok: false,
            detail: parsed.verdict === 'FINDINGS'
                ? findingsRefusalDetail(parsed)
                : `the current integration-review verdict is ${String(parsed.verdict)}, not PASS; run a fresh integration review`,
        };
    }
    const ledgerError = integrationConformanceLedgerDetail(parsed, derived.expected);
    if (ledgerError !== undefined) {
        return {
            ok: false,
            detail: ledgerError,
        };
    }
    const coverage = await verifyIntegrationCoverage({ workspace, change, runGit });
    if (!coverage.ok) {
        return {
            ok: false,
            detail: `the integration-review PASS is stale for the current plan or worktree: ${coverage.detail ?? 'the reviewed evidence is not current'}`,
        };
    }
    if (coverage.cleanTransition) {
        const currentDigest = await currentSpecDigest(workspace, change);
        const worktreeCurrent = await cleanTransitionWorktreeCurrent(workspace, change, currentDigest, parsed, runGit);
        if (!worktreeCurrent) {
            return {
                ok: false,
                detail: 'the integration-review PASS is stale for the current plan or worktree: the worktree carries changes after the clean base update',
            };
        }
    }
    return { ok: true };
}
/** The fresh-review remedy named by every conformance archive refusal. */
export function integrationFreshReviewRemedy(change) {
    return `run workflows(action: "start", definitionId: "integration-review", change: "${change}") and wait for its PASS`;
}
