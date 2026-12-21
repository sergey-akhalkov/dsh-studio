import { join } from 'node:path';
import { CHANGE_NAME } from './command-parse.js';
import { declaresSkipSpecs, MAX_REVIEW_RECORD_BYTES, readWorkspaceFile, verifyEvidence, } from './evidence.js';
import { defaultGit } from './git.js';
import { localRecordError } from './projection.js';
import { conformanceLedgerError, readExpectedConformance, } from './spec-conformance.js';
export function integrationRecordPath(change) {
    return `.dsh/workflows/records/integration-review/${change}/integration.json`;
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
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
                ? 'the current integration-review verdict is FINDINGS with an unresolved conformance obligation; repair the findings and run a fresh integration review'
                : `the current integration-review verdict is ${String(parsed.verdict)}, not PASS; run a fresh integration review`,
        };
    }
    if (parsed.conformance === undefined) {
        return {
            ok: false,
            detail: 'the current integration-review PASS predates the conformance ledger and needs a fresh integration review',
        };
    }
    const ledgerError = conformanceLedgerError(parsed.conformance, parsed.findings, 'PASS');
    if (ledgerError !== undefined) {
        return {
            ok: false,
            detail: `the integration-review PASS conformance ledger is invalid (${ledgerError}); run a fresh integration review`,
        };
    }
    const rows = parsed.conformance;
    const expectedIds = derived.expected.ids;
    const seen = new Set(rows.map((row) => row.id));
    const missing = expectedIds.filter((id) => !seen.has(id));
    const unknown = rows.map((row) => row.id).filter((id) => !expectedIds.includes(id));
    const gaps = rows.filter((row) => row.status !== 'met').map((row) => row.id);
    if (gaps.length > 0) {
        return {
            ok: false,
            detail: `the integration-review PASS conformance ledger has unresolved conformance gap(s): ${gaps.slice(0, 5).join(', ')}${gaps.length > 5 ? '…' : ''}; repair the gaps and run a fresh integration review`,
        };
    }
    if (missing.length > 0 || unknown.length > 0) {
        const parts = [];
        if (missing.length > 0) {
            parts.push(`missing ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}`);
        }
        if (unknown.length > 0) {
            parts.push(`unknown ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? '…' : ''}`);
        }
        return {
            ok: false,
            detail: `the integration-review PASS conformance ledger does not match the current expected IDs (${parts.join('; ')}); run a fresh integration review`,
        };
    }
    const current = await verifyEvidence({
        kind: 'record',
        rule: 'integration-review',
        change: '{name}',
        phase: 'integration',
        scope: 'whole',
        verdict: 'PASS',
        digest: 'current-worktree',
        path,
    }, { workspace, values: { name: change }, runGit });
    if (!current.ok) {
        return {
            ok: false,
            detail: `the integration-review PASS is stale for the current plan or worktree: ${current.failure.detail}`,
        };
    }
    return { ok: true };
}
/** The fresh-review remedy named by every conformance archive refusal. */
export function integrationFreshReviewRemedy(change) {
    return `run workflows(action: "start", definitionId: "integration-review", change: "${change}") and wait for its PASS`;
}
