import { createHash } from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
export class HeavyTaskError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
function startCoordinator(port, workspaceId, initialGeneration) {
    let minGeneration = initialGeneration;
    let admittedEvents = 0;
    let actionSequence = 0;
    const pendingHeavy = new Map();
    const post = (message) => {
        port.postMessage(message);
    };
    port.on('message', (raw) => {
        if (typeof raw !== 'object' || raw === null)
            return;
        const message = raw;
        switch (message.type) {
            case 'coordinator/event': {
                if (message.generation < minGeneration) {
                    post({
                        type: 'coordinator/ack',
                        commandId: message.commandId,
                        status: 'stale',
                        reason: 'event generation was fenced',
                    });
                    return;
                }
                admittedEvents += 1;
                post({
                    type: 'host/action',
                    action: {
                        id: `action-${++actionSequence}`,
                        workspaceId,
                        generation: message.generation,
                        name: 'event/admitted',
                        payload: {
                            eventId: message.event.eventId,
                            sequence: message.event.sequence,
                            kind: message.event.kind,
                        },
                        at: Date.now(),
                    },
                });
                post({ type: 'coordinator/ack', commandId: message.commandId, status: 'accepted' });
                return;
            }
            case 'coordinator/heavy': {
                if (message.generation < minGeneration) {
                    post({
                        type: 'coordinator/ack',
                        commandId: message.commandId,
                        status: 'stale',
                        reason: 'heavy job generation was fenced',
                    });
                    return;
                }
                pendingHeavy.set(message.jobId, { generation: message.generation, task: message.task });
                post({ type: 'coordinator/ack', commandId: message.commandId, status: 'accepted' });
                post({
                    type: 'heavy/request',
                    jobId: message.jobId,
                    workspaceId,
                    generation: message.generation,
                    task: message.task,
                    payload: message.payload,
                });
                return;
            }
            case 'coordinator/fence': {
                if (message.generation > minGeneration)
                    minGeneration = message.generation;
                for (const [jobId, job] of pendingHeavy) {
                    if (job.generation < minGeneration)
                        pendingHeavy.delete(jobId);
                }
                return;
            }
            case 'heavy/result': {
                const pending = pendingHeavy.get(message.jobId);
                if (pending === undefined)
                    return;
                pendingHeavy.delete(message.jobId);
                if (!message.ok || pending.generation < minGeneration)
                    return;
                post({
                    type: 'host/action',
                    action: {
                        id: `action-${++actionSequence}`,
                        workspaceId,
                        generation: pending.generation,
                        name: 'heavy/completed',
                        payload: { jobId: message.jobId, task: pending.task, value: message.value },
                        at: Date.now(),
                    },
                });
                post({ type: 'heavy/settled', jobId: message.jobId, ok: true, value: message.value });
                return;
            }
            case 'coordinator/ping': {
                post({
                    type: 'coordinator/pong',
                    pong: {
                        id: message.id,
                        workspaceId,
                        generation: minGeneration,
                        admittedEvents,
                        pendingHeavy: pendingHeavy.size,
                    },
                });
                return;
            }
            case 'coordinator/shutdown': {
                pendingHeavy.clear();
                port.removeAllListeners();
                port.close();
                return;
            }
        }
    });
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function expectPayload(payload, task) {
    if (!isRecord(payload)) {
        throw new HeavyTaskError('invalid-request', `${task} payload must be an object`);
    }
    return payload;
}
function expectRecordValue(value, label) {
    if (!isRecord(value)) {
        throw new HeavyTaskError('invalid-request', `${label} must be an object`);
    }
    return value;
}
function requireString(record, key, task) {
    const value = record[key];
    if (typeof value !== 'string' || value.length === 0) {
        throw new HeavyTaskError('invalid-request', `${task}.${key} must be a non-empty string`);
    }
    return value;
}
function optionalBoolean(record, key, task) {
    const value = record[key];
    if (value === undefined)
        return undefined;
    if (typeof value !== 'boolean') {
        throw new HeavyTaskError('invalid-request', `${task}.${key} must be a boolean`);
    }
    return value;
}
function requireFiniteNumber(record, key, task) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new HeavyTaskError('invalid-request', `${task}.${key} must be a finite number`);
    }
    return value;
}
function optionalNonNegativeNumber(record, key, task) {
    const value = record[key];
    if (value === undefined)
        return undefined;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new HeavyTaskError('invalid-request', `${task}.${key} must be a non-negative finite number`);
    }
    return value;
}
function requireHmacKey(value, task) {
    if (typeof value !== 'string' || !/^[a-fA-F0-9]+$/u.test(value) || value.length % 2 !== 0) {
        throw new HeavyTaskError('invalid-request', `${task}.hmacKeyHex must be a hex string`);
    }
    const key = Buffer.from(value, 'hex');
    if (key.length < 32) {
        throw new HeavyTaskError('invalid-request', `${task}.hmacKeyHex must encode at least 32 bytes`);
    }
    return key;
}
function throwIfAborted(signal) {
    if (signal?.aborted !== true)
        return;
    if (signal.reason instanceof Error)
        throw signal.reason;
    throw new HeavyTaskError('cancelled', 'task was aborted');
}
function waitOnShared(payload) {
    if (typeof payload !== 'object' || payload === null) {
        throw new HeavyTaskError('invalid-request', 'wait payload must be an object');
    }
    const record = payload;
    const shared = record.shared;
    const started = record.started;
    const index = record.index ?? 0;
    const expected = record.expected ?? 0;
    const timeoutMs = record.timeoutMs ?? 1000;
    if (!(shared instanceof SharedArrayBuffer)) {
        throw new HeavyTaskError('invalid-request', 'wait.shared must be a SharedArrayBuffer');
    }
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
        throw new HeavyTaskError('invalid-request', 'wait.index must be a non-negative integer');
    }
    if (typeof expected !== 'number' || !Number.isInteger(expected)) {
        throw new HeavyTaskError('invalid-request', 'wait.expected must be an integer');
    }
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 0) {
        throw new HeavyTaskError('invalid-request', 'wait.timeoutMs must be a non-negative number');
    }
    const view = new Int32Array(shared);
    if (index >= view.length) {
        throw new HeavyTaskError('invalid-request', 'wait.index is outside the shared buffer');
    }
    if (started !== undefined) {
        if (!(started instanceof SharedArrayBuffer)) {
            throw new HeavyTaskError('invalid-request', 'wait.started must be a SharedArrayBuffer');
        }
        const marker = new Int32Array(started);
        if (marker.length > 0) {
            Atomics.store(marker, 0, 1);
            Atomics.notify(marker, 0, 1);
        }
    }
    const result = Atomics.wait(view, index, expected, timeoutMs);
    return { result, value: Atomics.load(view, index) };
}
// shortcut: mirrors host/prompt.ts renderActiveRunsContext for serializable summaries;
// upgrade by importing prompt.ts once its pendingStep helper stops loading the run store.
function oneLine(value) {
    return value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ');
}
function boundedPromptValue(value) {
    return oneLine(value).slice(0, 80);
}
function pendingPromptStep(run) {
    if (run.branchPath !== undefined && run.branchPath.length > 0) {
        for (const id of run.branchPath) {
            const step = run.steps.find((entry) => entry.id === id);
            if (step !== undefined && (step.state === 'open' || step.state === 'blocked'))
                return step.id;
        }
    }
    if (run.nextStep !== undefined) {
        const selected = run.steps.find((step) => step.id === run.nextStep && (step.state === 'open' || step.state === 'blocked'));
        if (selected !== undefined)
            return selected.id;
    }
    return run.steps.find((step) => step.state === 'open' || step.state === 'blocked')?.id;
}
function renderPromptRuns(runs) {
    const active = runs.filter((run) => run.status === 'running' || run.status === 'blocked' || run.status === 'interrupted');
    if (active.length === 0)
        return '';
    const listed = active.length > 5 ? active.slice(0, 4) : active;
    const lines = listed.map((run) => {
        const pending = pendingPromptStep(run);
        const line = `- ${boundedPromptValue(run.definition.id)}: step ${boundedPromptValue(pending ?? 'end')} (${run.status}) run ${boundedPromptValue(run.id)}`;
        return oneLine(line).slice(0, 240);
    });
    if (active.length > 5)
        lines.push(oneLine(`- ${String(active.length - 4)} more active run(s)`));
    return lines.join('\n');
}
function readPromptRuns(record, task) {
    const rawRuns = record.runs;
    if (!Array.isArray(rawRuns)) {
        throw new HeavyTaskError('invalid-request', `${task}.runs must be an array`);
    }
    return rawRuns.map((rawRun, runIndex) => {
        const run = expectRecordValue(rawRun, `${task}.runs[${String(runIndex)}]`);
        const id = requireString(run, 'id', `${task}.runs[${String(runIndex)}]`);
        const status = requireString(run, 'status', `${task}.runs[${String(runIndex)}]`);
        const definition = expectRecordValue(run.definition, `${task}.runs[${String(runIndex)}].definition`);
        const definitionId = requireString(definition, 'id', `${task}.runs[${String(runIndex)}].definition`);
        if (!Array.isArray(run.steps)) {
            throw new HeavyTaskError('invalid-request', `${task}.runs[${String(runIndex)}].steps must be an array`);
        }
        const steps = run.steps.map((rawStep, stepIndex) => {
            const step = expectRecordValue(rawStep, `${task}.runs[${String(runIndex)}].steps[${String(stepIndex)}]`);
            return {
                id: requireString(step, 'id', `${task}.runs[${String(runIndex)}].steps`),
                state: requireString(step, 'state', `${task}.runs[${String(runIndex)}].steps`),
            };
        });
        const branchPath = run.branchPath;
        if (branchPath !== undefined &&
            (!Array.isArray(branchPath) || !branchPath.every((entry) => typeof entry === 'string'))) {
            throw new HeavyTaskError('invalid-request', `${task}.runs[${String(runIndex)}].branchPath must be a string array`);
        }
        if (run.nextStep !== undefined && typeof run.nextStep !== 'string') {
            throw new HeavyTaskError('invalid-request', `${task}.runs[${String(runIndex)}].nextStep must be a string`);
        }
        return {
            id,
            status,
            definition: { id: definitionId },
            steps,
            ...(branchPath === undefined ? {} : { branchPath: branchPath }),
            ...(run.nextStep === undefined ? {} : { nextStep: run.nextStep }),
        };
    });
}
function planRetention(payload, task) {
    const rawFiles = payload.files;
    if (!Array.isArray(rawFiles)) {
        throw new HeavyTaskError('invalid-request', `${task}.files must be an array`);
    }
    const files = rawFiles.map((rawFile, index) => {
        const file = expectRecordValue(rawFile, `${task}.files[${String(index)}]`);
        return {
            name: requireString(file, 'name', `${task}.files[${String(index)}]`),
            size: requireFiniteNumber(file, 'size', `${task}.files[${String(index)}]`),
            mtimeMs: requireFiniteNumber(file, 'mtimeMs', `${task}.files[${String(index)}]`),
        };
    });
    if (files.some((file) => file.size < 0)) {
        throw new HeavyTaskError('invalid-request', `${task}.files sizes must be non-negative`);
    }
    const now = requireFiniteNumber(payload, 'now', task);
    // Defaults mirror host/journal.ts MAX_WORKSPACE_BYTES and RETENTION_MS.
    const retentionMs = optionalNonNegativeNumber(payload, 'retentionMs', task) ?? 30 * 24 * 60 * 60 * 1000;
    const maxWorkspaceBytes = optionalNonNegativeNumber(payload, 'maxWorkspaceBytes', task) ?? 50 * 1024 * 1024;
    const cutoff = now - retentionMs;
    const journalFiles = files.filter((file) => /\.jsonl(?:\.1)?$/u.test(file.name));
    const remove = [];
    for (const file of journalFiles) {
        if (file.mtimeMs < cutoff)
            remove.push(file.name);
    }
    const retained = journalFiles.filter((file) => file.mtimeMs >= cutoff);
    let total = retained.reduce((sum, file) => sum + file.size, 0);
    for (const file of [...retained].sort((left, right) => left.mtimeMs - right.mtimeMs)) {
        if (total <= maxWorkspaceBytes)
            break;
        remove.push(file.name);
        total -= file.size;
    }
    const removed = new Set(remove);
    const kept = journalFiles.filter((file) => !removed.has(file.name));
    return {
        remove,
        kept,
        keptBytes: kept.reduce((sum, file) => sum + file.size, 0),
    };
}
function readSignaturePayload(value, label) {
    const record = expectRecordValue(value, label);
    const root = requireString(record, 'root', label);
    const rawEntries = record.entries;
    if (!Array.isArray(rawEntries)) {
        throw new HeavyTaskError('invalid-request', `${label}.entries must be an array`);
    }
    const entries = rawEntries.map((rawEntry, index) => {
        if (!Array.isArray(rawEntry) ||
            rawEntry.length !== 2 ||
            typeof rawEntry[0] !== 'string' ||
            typeof rawEntry[1] !== 'string') {
            throw new HeavyTaskError('invalid-request', `${label}.entries[${String(index)}] must be [path, stat]`);
        }
        return [rawEntry[0], rawEntry[1]];
    });
    return { root, entries };
}
function verifiedHistoryRuntimeCode(code) {
    switch (code) {
        case 'invalid-request':
            return 'invalid-request';
        case 'queue-overflow':
            return 'queue-items-overflow';
        case 'file-too-large':
            return 'file-too-large';
        case 'unreadable-store':
            return 'unreadable-store';
        case 'corrupt-hmac':
            return 'corrupt-hmac';
        case 'invalid-run':
            return 'invalid-run';
        case 'stale-revision':
            return 'stale-revision';
        case 'stale-projection':
            return 'stale-projection';
        default:
            return 'task-failed';
    }
}
function stringArrayValue(value, label) {
    if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
        throw new HeavyTaskError('invalid-request', `${label} must be a string array`);
    }
    return [...value];
}
function readTriggerDedupeSpec(value, label) {
    const record = expectRecordValue(value, label);
    const keys = record.keys === undefined ? [] : stringArrayValue(record.keys, `${label}.keys`);
    let currentChange;
    if (record.currentChange !== undefined) {
        if (typeof record.currentChange !== 'string') {
            throw new HeavyTaskError('invalid-request', `${label}.currentChange must be a string`);
        }
        currentChange = record.currentChange;
    }
    let taskReviewTaskIds;
    if (record.taskReviewTaskIds !== undefined) {
        taskReviewTaskIds = stringArrayValue(record.taskReviewTaskIds, `${label}.taskReviewTaskIds`);
    }
    return {
        keys,
        ...(currentChange === undefined ? {} : { currentChange }),
        ...(taskReviewTaskIds === undefined ? {} : { taskReviewTaskIds }),
    };
}
function reconstructedIsDuplicate(spec) {
    const keys = new Set(spec.keys);
    const currentChange = spec.currentChange;
    const taskReviewBypass = (spec.taskReviewTaskIds?.length ?? 0) > 0;
    return (key, definition) => {
        if (isRecord(definition)) {
            if (definition.id === 'task-review' && taskReviewBypass)
                return false;
            const trigger = definition.trigger;
            if (isRecord(trigger) && trigger.condition !== undefined && currentChange !== undefined) {
                return keys.has(`${key}\u0000${currentChange}`);
            }
        }
        return keys.has(key);
    };
}
function normalizeConditionMap(value, label) {
    const map = new Map();
    if (value instanceof Map) {
        for (const [key, entry] of value.entries()) {
            if (typeof key !== 'string' || typeof entry !== 'boolean') {
                throw new HeavyTaskError('invalid-request', `${label} must map ids to booleans`);
            }
            map.set(key, entry);
        }
        return map;
    }
    if (!Array.isArray(value)) {
        throw new HeavyTaskError('invalid-request', `${label} must be a Map or [id, boolean] entries`);
    }
    for (const [index, rawEntry] of value.entries()) {
        if (!Array.isArray(rawEntry) ||
            rawEntry.length !== 2 ||
            typeof rawEntry[0] !== 'string' ||
            typeof rawEntry[1] !== 'boolean') {
            throw new HeavyTaskError('invalid-request', `${label}[${String(index)}] must be [id, boolean]`);
        }
        map.set(rawEntry[0], rawEntry[1]);
    }
    return map;
}
function normalizeTriggerContext(value, payload, task) {
    const context = value === undefined ? {} : { ...expectRecordValue(value, `${task}.context`) };
    if (context.conditions !== undefined) {
        context.conditions = normalizeConditionMap(context.conditions, `${task}.context.conditions`);
    }
    if (context.isDuplicate !== undefined) {
        if (typeof context.isDuplicate !== 'function') {
            throw new HeavyTaskError('invalid-request', `${task}.context.isDuplicate must be omitted in worker payloads; pass dedupeKeys or dedupe data`);
        }
        // Legacy in-process callers may still supply the callback directly.
        return context;
    }
    let spec;
    if (payload.dedupe !== undefined) {
        spec = readTriggerDedupeSpec(payload.dedupe, `${task}.dedupe`);
    }
    else if (context.dedupe !== undefined) {
        spec = readTriggerDedupeSpec(context.dedupe, `${task}.context.dedupe`);
    }
    else if (payload.dedupeKeys !== undefined) {
        spec = { keys: stringArrayValue(payload.dedupeKeys, `${task}.dedupeKeys`) };
    }
    else if (context.dedupeKeys !== undefined) {
        spec = { keys: stringArrayValue(context.dedupeKeys, `${task}.context.dedupeKeys`) };
    }
    else {
        spec = { keys: [] };
    }
    context.isDuplicate = reconstructedIsDuplicate(spec);
    return context;
}
async function normalizeEvidenceContext(value, payload, task) {
    const context = value === undefined ? {} : { ...expectRecordValue(value, `${task}.context`) };
    if (Array.isArray(context.records)) {
        const map = new Map();
        for (const [index, rawEntry] of context.records.entries()) {
            if (!Array.isArray(rawEntry) ||
                rawEntry.length !== 2 ||
                typeof rawEntry[0] !== 'string' ||
                !isRecord(rawEntry[1])) {
                throw new HeavyTaskError('invalid-request', `${task}.context.records[${String(index)}] must be [path, record]`);
            }
            map.set(rawEntry[0], rawEntry[1]);
        }
        context.records = map;
    }
    else if (context.records !== undefined && !(context.records instanceof Map)) {
        throw new HeavyTaskError('invalid-request', `${task}.context.records must be a Map or [path, record] entries`);
    }
    const marker = payload.runGit !== undefined ? payload.runGit : context.runGit;
    if (typeof marker === 'function') {
        // Legacy in-process callers may still supply a GitRunner directly.
        context.runGit = marker;
    }
    else if (marker === 'default') {
        const { defaultGit } = await import('../git.js');
        context.runGit = defaultGit;
    }
    else if (marker !== undefined) {
        throw new HeavyTaskError('invalid-request', `${task}.runGit must be "default" in worker payloads`);
    }
    return context;
}
async function executeTask(task, payload, signal) {
    switch (task) {
        case 'echo':
            return payload;
        case 'sha256': {
            if (typeof payload !== 'string') {
                throw new HeavyTaskError('invalid-request', 'sha256 payload must be a string');
            }
            return createHash('sha256').update(payload).digest('hex');
        }
        case 'wait':
            return waitOnShared(payload);
        case 'recovery/execution': {
            const record = expectPayload(payload, task);
            const input = expectRecordValue(record.input, `${task}.input`);
            const { recoverExecution } = await import('../execution/recovery.js');
            return recoverExecution(input);
        }
        case 'recovery/change-lead': {
            const record = expectPayload(payload, task);
            const input = expectRecordValue(record.input, `${task}.input`);
            const { recoverChangeLead } = await import('../execution/recovery.js');
            return recoverChangeLead(input);
        }
        case 'reconciliation/assessments': {
            const record = expectPayload(payload, task);
            const input = expectRecordValue(record.input, `${task}.input`);
            const { reconcileAssessmentObligations } = await import('../execution/recovery.js');
            return reconcileAssessmentObligations(input);
        }
        case 'adoption/verify': {
            const record = expectPayload(payload, task);
            const workspace = requireString(record, 'workspace', task);
            const change = requireString(record, 'change', task);
            const { verifyAdoptionEvidence } = await import('../adoption.js');
            return verifyAdoptionEvidence(workspace, change);
        }
        case 'trigger/evaluate': {
            const record = expectPayload(payload, task);
            const definition = expectRecordValue(record.definition, `${task}.definition`);
            const event = expectRecordValue(record.event, `${task}.event`);
            const context = normalizeTriggerContext(record.context, record, task);
            const { evaluateDefinitionTrigger } = await import('../triggers.js');
            return evaluateDefinitionTrigger(definition, event, context);
        }
        case 'trigger/classify-intent': {
            const record = expectPayload(payload, task);
            const text = requireString(record, 'text', task);
            const { classifyIntent } = await import('../triggers.js');
            return classifyIntent(text);
        }
        case 'trigger/evaluate-intent': {
            const record = expectPayload(payload, task);
            const definition = expectRecordValue(record.definition, `${task}.definition`);
            const classification = expectRecordValue(record.classification, `${task}.classification`);
            const context = normalizeTriggerContext(record.context, record, task);
            const { evaluateIntentDefinition } = await import('../triggers.js');
            return evaluateIntentDefinition(definition, classification, context);
        }
        case 'prompt/active-runs': {
            const record = expectPayload(payload, task);
            return { text: renderPromptRuns(readPromptRuns(record, task)) };
        }
        case 'retention/plan': {
            const record = expectPayload(payload, task);
            return planRetention(record, task);
        }
        case 'runtime/cold-start-replay': {
            const record = expectPayload(payload, task);
            const areaDir = requireString(record, 'areaDir', task);
            const hmacKey = requireHmacKey(record.hmacKeyHex, task);
            const rawMax = record.maxSegmentBytes;
            if (rawMax !== undefined &&
                (typeof rawMax !== 'number' || !Number.isSafeInteger(rawMax) || rawMax <= 0)) {
                throw new HeavyTaskError('invalid-request', `${task}.maxSegmentBytes must be a positive integer`);
            }
            const { RuntimeJournal } = await import('./journal.js');
            const journal = new RuntimeJournal(areaDir, hmacKey, rawMax === undefined ? {} : { maxSegmentBytes: rawMax });
            const checkpoint = await journal.open();
            throwIfAborted(signal);
            const records = await journal.records();
            const watermarks = journal.watermarks();
            const outbox = await journal.pendingOutbox();
            return { checkpoint, records, watermarks, outbox };
        }
        case 'verified-history/load': {
            const { executeVerifiedHistoryTask, VerifiedHistoryError } = await import('./verified-history.js');
            try {
                return await executeVerifiedHistoryTask(payload, signal);
            }
            catch (error) {
                if (error instanceof VerifiedHistoryError) {
                    throw new HeavyTaskError(verifiedHistoryRuntimeCode(error.code), error.message);
                }
                throw error;
            }
        }
        case 'projection/verify': {
            const record = expectPayload(payload, task);
            const hmacKey = requireHmacKey(record.hmacKeyHex, task);
            const { verifySignedProjection } = await import('./projection-exchange.js');
            return verifySignedProjection(record.document, hmacKey);
        }
        case 'review/context': {
            const record = expectPayload(payload, task);
            const input = expectRecordValue(record.input, `${task}.input`);
            if (!Array.isArray(input.changedFiles) ||
                !Array.isArray(input.evidence) ||
                !Array.isArray(input.mandatoryPaths) ||
                !Array.isArray(input.mandatoryEvidenceIds)) {
                throw new HeavyTaskError('invalid-request', `${task}.input must carry changedFiles, evidence, mandatoryPaths and mandatoryEvidenceIds arrays`);
            }
            const { ReviewContextPlanner } = await import('../review/reviewer-efficiency.js');
            const planner = new ReviewContextPlanner();
            return planner.plan(input);
        }
        case 'review/prepare-inputs': {
            const record = expectPayload(payload, task);
            const worktree = requireString(record, 'worktree', task);
            const full = optionalBoolean(record, 'full', task);
            const [{ prepareReviewInputs }, { defaultGit }] = await Promise.all([
                import('../review/preparation.js'),
                import('../git.js'),
            ]);
            const prepared = await prepareReviewInputs(worktree, defaultGit, {
                ...(full === undefined ? {} : { full }),
                ...(signal === undefined ? {} : { signal }),
            });
            return {
                root: prepared.root,
                completeness: prepared.completeness,
                headOid: prepared.headOid,
                repositoryIdentity: prepared.repositoryIdentity,
                worktreeIdentity: prepared.worktreeIdentity,
                verifiedInputsDigest: prepared.verifiedInputsDigest,
                generation: prepared.generation,
                changedPaths: [...prepared.changedPaths],
                changed: prepared.changed.map((entry) => ({ ...entry })),
                snapshotKeyInputs: { ...prepared.snapshotKeyInputs },
            };
        }
        case 'review/worktree-digest': {
            const record = expectPayload(payload, task);
            const worktree = requireString(record, 'worktree', task);
            const refresh = optionalBoolean(record, 'refresh', task);
            const { defaultGit, worktreeDigest } = await import('../git.js');
            const digest = await worktreeDigest(worktree, defaultGit, signal, refresh === true ? { refresh: true } : undefined);
            return { digest };
        }
        case 'review/input-signature': {
            const record = expectPayload(payload, task);
            const kind = requireString(record, 'kind', task);
            if (kind !== 'spec' && kind !== 'reviewed') {
                throw new HeavyTaskError('invalid-request', `${task}.kind must be "spec" or "reviewed"`);
            }
            const changeDir = requireString(record, 'changeDir', task);
            const [{ defaultGit }, { reviewedInputs, signatureHash, specInputs }] = await Promise.all([
                import('../git.js'),
                import('../review-snapshot.js'),
            ]);
            let signature;
            if (kind === 'spec') {
                signature = await specInputs(changeDir);
            }
            else {
                const cwd = requireString(record, 'cwd', task);
                signature = await reviewedInputs(cwd, changeDir, defaultGit, signal);
            }
            const entries = [...signature.entries].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
            return { root: signature.root, entries, signatureHash: signatureHash(signature) };
        }
        case 'review/changed-inputs': {
            const record = expectPayload(payload, task);
            const previous = readSignaturePayload(record.previous, `${task}.previous`);
            const current = readSignaturePayload(record.current, `${task}.current`);
            const { changedInputPaths } = await import('../review-snapshot.js');
            return {
                paths: changedInputPaths({ root: previous.root, entries: new Map(previous.entries) }, { root: current.root, entries: new Map(current.entries) }),
            };
        }
        case 'review/snapshot-key': {
            const record = expectPayload(payload, task);
            const input = expectRecordValue(record.input, `${task}.input`);
            const { snapshotKey } = await import('../review/snapshot-cache.js');
            return { key: snapshotKey(input) };
        }
        case 'review/snapshot-verify': {
            const record = expectPayload(payload, task);
            const directory = requireString(record, 'directory', task);
            const { verifyManifest } = await import('../review/snapshot-cache.js');
            const manifest = record.manifest === undefined
                ? undefined
                : record.manifest;
            return verifyManifest(directory, manifest);
        }
        case 'evidence/verify': {
            const record = expectPayload(payload, task);
            const evidence = expectRecordValue(record.evidence, `${task}.evidence`);
            const item = record.item;
            if (item !== undefined && typeof item !== 'string') {
                throw new HeavyTaskError('invalid-request', `${task}.item must be a string`);
            }
            const context = await normalizeEvidenceContext(record.context, record, task);
            const { verifyEvidence } = await import('../evidence.js');
            return verifyEvidence(evidence, context, item);
        }
        case 'evidence/spec-digest': {
            const record = expectPayload(payload, task);
            const changeDir = requireString(record, 'changeDir', task);
            const { specDigest } = await import('../evidence.js');
            return { digest: await specDigest(changeDir) };
        }
        case 'evidence/review-digest': {
            const record = expectPayload(payload, task);
            const input = expectRecordValue(record.input, `${task}.input`);
            const { reviewDigest } = await import('../evidence.js');
            return { digest: reviewDigest(input) };
        }
        case 'evidence/hash-spec-artifacts': {
            const record = expectPayload(payload, task);
            const rawFiles = record.files;
            if (!Array.isArray(rawFiles)) {
                throw new HeavyTaskError('invalid-request', `${task}.files must be an array`);
            }
            const files = new Map();
            for (const [index, rawFile] of rawFiles.entries()) {
                if (!Array.isArray(rawFile) ||
                    rawFile.length !== 2 ||
                    typeof rawFile[0] !== 'string' ||
                    typeof rawFile[1] !== 'string') {
                    throw new HeavyTaskError('invalid-request', `${task}.files[${String(index)}] must be [name, content]`);
                }
                files.set(rawFile[0], rawFile[1]);
            }
            const skipSpecs = optionalBoolean(record, 'skipSpecs', task) ?? false;
            const { hashSpecArtifactFiles } = await import('../evidence.js');
            return { digest: hashSpecArtifactFiles(files, skipSpecs) };
        }
        default:
            throw new HeavyTaskError('unknown-task', `unknown heavy task: ${task}`);
    }
}
/** Execute one pure serializable heavy task off-thread or on the fallback path. */
export async function executeHeavyTask(task, payload, signal) {
    throwIfAborted(signal);
    const value = await executeTask(task, payload, signal);
    throwIfAborted(signal);
    return value;
}
function startHeavyWorker(port) {
    const post = (message) => {
        port.postMessage(message);
    };
    post({ type: 'heavy/ready' });
    port.on('message', (raw) => {
        if (typeof raw !== 'object' || raw === null)
            return;
        const message = raw;
        if (message.type === 'heavy/shutdown') {
            port.removeAllListeners();
            port.close();
            return;
        }
        if (message.type !== 'heavy/execute')
            return;
        void executeHeavyTask(message.task, message.payload).then((value) => {
            post({ type: 'heavy/result', jobId: message.jobId, ok: true, value });
        }, (error) => {
            const code = error instanceof HeavyTaskError
                ? error.code
                : error instanceof TypeError
                    ? 'invalid-request'
                    : 'task-failed';
            post({
                type: 'heavy/result',
                jobId: message.jobId,
                ok: false,
                error: { code, message: errorMessage(error) },
            });
        });
    });
}
const port = parentPort;
if (port !== null) {
    const init = workerData;
    if (init?.role === 'coordinator' &&
        typeof init.workspaceId === 'string' &&
        init.workspaceId.length > 0) {
        startCoordinator(port, init.workspaceId, init.generation ?? 1);
    }
    else if (init?.role === 'heavy') {
        startHeavyWorker(port);
    }
}
