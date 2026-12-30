import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { collectPlanInputs, hashPlanInputs, planInputDigestAtCommit } from './review-admission.js';
class DeliveryRecordError extends Error {
}
function invalid(reason) {
    throw new DeliveryRecordError(reason);
}
function isObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function checkFields(value, label, allowed) {
    for (const key of Object.keys(value)) {
        if (!allowed.includes(key))
            invalid(`${label} has unknown field "${key}"`);
    }
}
function parsePr(value, label) {
    if (!isObject(value))
        invalid(`${label} must be an object`);
    checkFields(value, label, ['url', 'state', 'mergeCommit']);
    if (typeof value.url !== 'string' || value.url.trim() === '') {
        invalid(`${label}.url must be a non-empty string`);
    }
    if (value.state !== 'open' && value.state !== 'merged') {
        invalid(`${label}.state must be open or merged`);
    }
    if (value.state === 'open') {
        if (value.mergeCommit !== undefined)
            invalid(`open ${label} cannot have mergeCommit`);
        return { url: value.url, state: 'open' };
    }
    if (typeof value.mergeCommit !== 'string' || !/^[0-9a-fA-F]{7,40}$/u.test(value.mergeCommit)) {
        invalid(`merged ${label} requires a 7-40 character hex mergeCommit`);
    }
    return { url: value.url, state: 'merged', mergeCommit: value.mergeCommit };
}
function parseRelease(value) {
    if (!isObject(value))
        invalid('release must be an object');
    checkFields(value, 'release', ['state', 'version']);
    if (value.state !== 'released')
        invalid('release.state must be released');
    if (value.version !== undefined &&
        (typeof value.version !== 'string' || value.version.trim() === '')) {
        invalid('release.version must be a non-empty string');
    }
    return {
        state: 'released',
        ...(value.version === undefined ? {} : { version: value.version }),
    };
}
/** Parse and validate one delivery record; any schema or sequence error rejects the whole file. */
export function parseDeliveryRecord(text, source = 'openspec/changes/<name>/reviews/delivery.json') {
    try {
        let raw;
        try {
            raw = JSON.parse(text.replace(/^\uFEFF/u, ''));
        }
        catch (error) {
            invalid(`malformed JSON: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (!isObject(raw))
            invalid('record must be a JSON object');
        checkFields(raw, 'record', ['schema', 'planPr', 'implementationPr', 'release', 'sync']);
        if (raw.schema !== 1)
            invalid('schema must be 1');
        const planPr = raw.planPr === undefined ? undefined : parsePr(raw.planPr, 'planPr');
        const implementationPr = raw.implementationPr === undefined
            ? undefined
            : parsePr(raw.implementationPr, 'implementationPr');
        const release = raw.release === undefined ? undefined : parseRelease(raw.release);
        if (raw.sync !== undefined && typeof raw.sync !== 'boolean') {
            invalid('sync must be a boolean');
        }
        if (implementationPr !== undefined && planPr?.state !== 'merged') {
            invalid('implementationPr requires a merged planPr');
        }
        if (release !== undefined && implementationPr?.state !== 'merged') {
            invalid('release requires a merged implementationPr');
        }
        if (raw.sync === true && implementationPr?.state !== 'merged') {
            invalid('sync true requires a merged implementationPr');
        }
        if (planPr !== undefined &&
            implementationPr !== undefined &&
            planPr.url === implementationPr.url &&
            !(planPr.state === 'merged' && implementationPr.state === 'merged')) {
            invalid('planPr and implementationPr URLs must differ unless both are merged');
        }
        return {
            ok: true,
            record: {
                schema: 1,
                ...(planPr === undefined ? {} : { planPr }),
                ...(implementationPr === undefined ? {} : { implementationPr }),
                ...(release === undefined ? {} : { release }),
                ...(raw.sync === undefined ? {} : { sync: raw.sync }),
            },
        };
    }
    catch (error) {
        if (error instanceof DeliveryRecordError) {
            return { ok: false, error: `${source}: ${error.message}` };
        }
        throw error;
    }
}
/** Compare the plan at the recorded merge commit with the active working-tree plan inputs. */
async function verifyPlanMerge(workspace, change, changeDir, mergeCommit) {
    const collection = await collectPlanInputs(changeDir);
    if (!collection.complete)
        return 'unverified';
    const merged = await planInputDigestAtCommit(workspace, change, mergeCommit);
    if (merged === null)
        return 'unverified';
    return merged === hashPlanInputs(collection.files) ? 'current' : 'mismatch';
}
/**
 * Read one change's delivery fact. ENOENT is legacy; an existing but unreadable or invalid file is
 * invalid. Archived changes skip the active-plan merge check because their plan moved to archive.
 */
export async function readDeliveryFact(workspace, change, archivedName) {
    const archived = archivedName !== undefined;
    const folder = archived
        ? join(workspace, 'openspec', 'changes', 'archive', archivedName)
        : join(workspace, 'openspec', 'changes', change);
    const source = archived
        ? `openspec/changes/archive/${archivedName}/reviews/delivery.json`
        : `openspec/changes/${change}/reviews/delivery.json`;
    let text;
    try {
        text = await readFile(join(folder, 'reviews', 'delivery.json'), 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return { mode: 'legacy' };
        return {
            mode: 'invalid',
            error: `${source}: unreadable (${error instanceof Error ? error.message : String(error)})`,
        };
    }
    const parsed = parseDeliveryRecord(text, source);
    if (!parsed.ok)
        return { mode: 'invalid', error: parsed.error };
    const record = parsed.record;
    const mergeCommit = record.planPr?.mergeCommit;
    if (archived || record.planPr?.state !== 'merged' || mergeCommit === undefined) {
        return { mode: 'record', record };
    }
    const planMerge = await verifyPlanMerge(workspace, change, folder, mergeCommit);
    return { mode: 'record', record, planMerge };
}
