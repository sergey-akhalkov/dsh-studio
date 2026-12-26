import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const TIMEOUT_OUTCOME_DOMAIN = 'workflows/timeout-outcome/v1';
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function outcomeDirectory(workspace) {
    return join(workspace, '.dsh', 'workflows', 'timeout-outcomes');
}
function outcomeFile(workspace, dedupeKey) {
    const name = createHash('sha256').update(dedupeKey).digest('hex').slice(0, 32);
    return join(outcomeDirectory(workspace), `${name}.json`);
}
function parseObligation(value) {
    if (!isRecord(value))
        return undefined;
    const definition = value.definition;
    if (typeof value.workspace !== 'string' ||
        value.workspace === '' ||
        typeof value.session !== 'string' ||
        value.session === '' ||
        typeof value.turn !== 'number' ||
        !Number.isSafeInteger(value.turn) ||
        !isRecord(definition) ||
        typeof definition.id !== 'string' ||
        typeof definition.name !== 'string' ||
        typeof definition.version !== 'number' ||
        !Array.isArray(value.steps) ||
        !value.steps.every((step) => typeof step === 'string') ||
        typeof value.dedupeKey !== 'string' ||
        value.dedupeKey === '' ||
        !isRecord(value.context) ||
        typeof value.capturedAt !== 'number' ||
        !Number.isFinite(value.capturedAt)) {
        return undefined;
    }
    return {
        workspace: value.workspace,
        session: value.session,
        turn: value.turn,
        definition: {
            id: definition.id,
            name: definition.name,
            version: definition.version,
        },
        steps: value.steps,
        dedupeKey: value.dedupeKey,
        context: value.context,
        capturedAt: value.capturedAt,
    };
}
/** Persist one finalized timeout outcome in a host-authenticated file independent of run files. */
export async function persistTimeoutOutcome(workspace, obligation, auth) {
    try {
        const directory = outcomeDirectory(workspace);
        await mkdir(directory, { recursive: true });
        const file = outcomeFile(workspace, obligation.dedupeKey);
        const temporary = `${file}.${String(process.pid)}.${randomBytes(4).toString('hex')}.tmp`;
        const stored = {
            v: 1,
            obligation,
            signature: auth.sign(TIMEOUT_OUTCOME_DOMAIN, obligation),
        };
        await writeFile(temporary, `${JSON.stringify(stored)}\n`, { encoding: 'utf8', mode: 0o600 });
        await rename(temporary, file);
        return true;
    }
    catch {
        return false;
    }
}
async function readStoredOutcome(file, auth) {
    try {
        const parsed = JSON.parse(await readFile(file, 'utf8'));
        if (!isRecord(parsed) ||
            parsed.v !== 1 ||
            typeof parsed.signature !== 'string' ||
            !auth.verify(TIMEOUT_OUTCOME_DOMAIN, parsed.obligation, parsed.signature)) {
            return undefined;
        }
        return parseObligation(parsed.obligation);
    }
    catch {
        return undefined;
    }
}
/** Load and verify all durable timeout outcomes for one workspace. */
export async function listTimeoutOutcomes(workspace, auth) {
    let entries;
    try {
        entries = await readdir(outcomeDirectory(workspace));
    }
    catch {
        return [];
    }
    const outcomes = [];
    for (const entry of entries) {
        if (!entry.endsWith('.json'))
            continue;
        const obligation = await readStoredOutcome(join(outcomeDirectory(workspace), entry), auth);
        if (obligation !== undefined)
            outcomes.push(obligation);
    }
    return outcomes;
}
/** Remove a durable queued outcome after its authenticated historical write is confirmed. */
export async function removeTimeoutOutcome(workspace, obligation) {
    await unlink(outcomeFile(workspace, obligation.dedupeKey)).catch(() => undefined);
}
