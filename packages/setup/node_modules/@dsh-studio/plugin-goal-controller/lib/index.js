import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import z from '@deepseek-ai/schemastery';
import { BLOCKER_CATEGORIES, buildRoundContext, classifyTurnEnd, createRecord, decide, invariantViolations, normalizeEffectResource, normalizeVerificationResult, parseBlockerProposal, projectPhase, projectStatus, restoreOwnerBlocker, retryDelayMs, validateBlockerProposal, validatePersistedRecord, } from './core.js';
import { createGoalEvaluatorServices, } from './services.js';
export * from './core.js';
export const name = '@dsh-studio/plugin-goal-controller';
export const inject = ['agents', 'goals', 'tools', 'sessions'];
export const DEFAULT_CONFIG = Object.freeze({
    enabled: true,
    retryDelaysMs: Object.freeze([5000, 15000, 60000, 300000, 900000]),
    leaseMs: 120000,
    reconcileIntervalMs: 30000,
    roundCeilingIncrement: 1000,
    verificationTimeoutMs: 60000,
    mountProviders: true,
    evaluator: Object.freeze({ provider: 'spawn', preset: 'goal-evaluator' }),
    ownerDependencyProbes: Object.freeze([]),
});
export const Config = z.object({
    enabled: z.boolean().default(DEFAULT_CONFIG.enabled),
    retryDelaysMs: z.array(z.number()).default([...DEFAULT_CONFIG.retryDelaysMs]),
    leaseMs: z.number().default(DEFAULT_CONFIG.leaseMs),
    reconcileIntervalMs: z.number().default(DEFAULT_CONFIG.reconcileIntervalMs),
    roundCeilingIncrement: z.number().default(DEFAULT_CONFIG.roundCeilingIncrement),
    verificationTimeoutMs: z.number().default(DEFAULT_CONFIG.verificationTimeoutMs),
    mountProviders: z.boolean().default(DEFAULT_CONFIG.mountProviders),
    evaluator: z.any(),
    ownerDependencyProbes: z.any(),
});
function positiveInteger(value, field) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
        throw new TypeError(`${field} must be a positive safe integer`);
    }
    return value;
}
function resolveEvaluator(raw) {
    if (raw === undefined)
        return DEFAULT_CONFIG.evaluator;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new TypeError('evaluator must be an object');
    }
    const input = raw;
    const allowed = ['provider', 'model', 'reasoningEffort', 'preset'];
    for (const key of Object.keys(input)) {
        if (!allowed.includes(key))
            throw new TypeError(`evaluator: unknown config field "${key}"`);
    }
    const text = (field) => {
        const value = input[field];
        if (value === undefined)
            return undefined;
        if (typeof value !== 'string' || value.trim() === '') {
            throw new TypeError(`evaluator.${field} must be a non-empty string`);
        }
        return value.trim();
    };
    const provider = text('provider') ?? DEFAULT_CONFIG.evaluator.provider;
    const preset = text('preset') ?? DEFAULT_CONFIG.evaluator.preset;
    const model = text('model');
    const reasoningEffort = text('reasoningEffort');
    return Object.freeze({
        provider,
        preset,
        ...(model === undefined ? {} : { model }),
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    });
}
function resolveProbes(raw) {
    if (raw === undefined)
        return DEFAULT_CONFIG.ownerDependencyProbes;
    if (!Array.isArray(raw))
        throw new TypeError('ownerDependencyProbes must be an array');
    return Object.freeze(raw.map((entry, index) => {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
            throw new TypeError(`ownerDependencyProbes[${index}] must be an object`);
        }
        const input = entry;
        for (const key of Object.keys(input)) {
            if (!['category', 'command', 'args', 'timeoutMs'].includes(key)) {
                throw new TypeError(`ownerDependencyProbes[${index}]: unknown field "${key}"`);
            }
        }
        if (typeof input.category !== 'string' ||
            !BLOCKER_CATEGORIES.includes(input.category)) {
            throw new TypeError(`ownerDependencyProbes[${index}].category must be one of ${BLOCKER_CATEGORIES.join(', ')}`);
        }
        if (typeof input.command !== 'string' || input.command.trim() === '') {
            throw new TypeError(`ownerDependencyProbes[${index}].command must be a non-empty string`);
        }
        if (input.args !== undefined &&
            (!Array.isArray(input.args) || !input.args.every((arg) => typeof arg === 'string'))) {
            throw new TypeError(`ownerDependencyProbes[${index}].args must be a string array`);
        }
        const timeoutMs = input.timeoutMs === undefined
            ? undefined
            : positiveInteger(input.timeoutMs, `ownerDependencyProbes[${index}].timeoutMs`);
        return Object.freeze({
            category: input.category,
            command: input.command.trim(),
            ...(input.args === undefined ? {} : { args: Object.freeze([...input.args]) }),
            ...(timeoutMs === undefined ? {} : { timeoutMs }),
        });
    }));
}
export function resolveConfig(config) {
    const retryDelaysMs = config?.retryDelaysMs ?? [...DEFAULT_CONFIG.retryDelaysMs];
    if (!Array.isArray(retryDelaysMs) || retryDelaysMs.length === 0) {
        throw new TypeError('retryDelaysMs must be a non-empty array');
    }
    for (const delay of retryDelaysMs)
        positiveInteger(delay, 'retryDelaysMs entry');
    return Object.freeze({
        enabled: config?.enabled ?? DEFAULT_CONFIG.enabled,
        retryDelaysMs: Object.freeze([...retryDelaysMs]),
        leaseMs: positiveInteger(config?.leaseMs ?? DEFAULT_CONFIG.leaseMs, 'leaseMs'),
        reconcileIntervalMs: positiveInteger(config?.reconcileIntervalMs ?? DEFAULT_CONFIG.reconcileIntervalMs, 'reconcileIntervalMs'),
        roundCeilingIncrement: positiveInteger(config?.roundCeilingIncrement ?? DEFAULT_CONFIG.roundCeilingIncrement, 'roundCeilingIncrement'),
        verificationTimeoutMs: positiveInteger(config?.verificationTimeoutMs ?? DEFAULT_CONFIG.verificationTimeoutMs, 'verificationTimeoutMs'),
        mountProviders: config?.mountProviders ?? DEFAULT_CONFIG.mountProviders,
        evaluator: resolveEvaluator(config?.evaluator),
        ownerDependencyProbes: resolveProbes(config?.ownerDependencyProbes),
    });
}
class DomainRecordStore {
    domain;
    table;
    constructor(domain, table) {
        this.domain = domain;
        this.table = table;
    }
    static async open(facility) {
        const schema = {
            parse(value) {
                if (!validatePersistedRecord(value))
                    throw new Error('invalid goal-controller execution record');
                return value;
            },
            safeParse(value) {
                return validatePersistedRecord(value) ? { success: true, data: value } : { success: false };
            },
        };
        const domain = await facility.open({
            name: 'goal_controller',
            version: 1,
            layout: 'per-record',
            invalidRecords: 'backup-and-skip',
            tables: { executions: { valueSchema: schema } },
        });
        return new DomainRecordStore(domain, domain.table('executions'));
    }
    get(sessionId) {
        const value = this.table.get(sessionId);
        return validatePersistedRecord(value) ? value : undefined;
    }
    async put(record) {
        await this.table.put(record.sessionId, record);
    }
    async delete(sessionId) {
        const existed = this.table.get(sessionId);
        if (existed !== undefined)
            await this.table.delete(sessionId);
    }
    async close() {
        await this.domain.close();
    }
}
export class MemoryRecordStore {
    records = new Map();
    get(sessionId) {
        return this.records.get(sessionId);
    }
    async put(record) {
        this.records.set(record.sessionId, record);
    }
    async delete(sessionId) {
        this.records.delete(sessionId);
    }
}
function isSubagent(agent) {
    try {
        const header = agent.session.header;
        return header?.origin === 'subagent' || header?.origin === 'side';
    }
    catch {
        return false;
    }
}
function trySessionEvents(agent) {
    try {
        return agent.session.snapshotEvents();
    }
    catch {
        return undefined;
    }
}
function sessionEvents(agent) {
    return trySessionEvents(agent) ?? [];
}
function goalRef(goal) {
    return { id: goal.id, revision: goal.revision };
}
function goalLike(goal) {
    return {
        id: goal.id,
        revision: goal.revision,
        objective: goal.objective,
        phase: goal.phase,
        ...(goal.blockedReason === undefined ? {} : { blockedReason: goal.blockedReason }),
        roundsStarted: goal.roundsStarted,
        maxGoalRounds: goal.maxGoalRounds,
        ...(typeof goal.updatedAt === 'number'
            ? { updatedAt: goal.updatedAt }
            : {}),
    };
}
function ownerLimitBlocker(limit, roundsStarted, revision, now) {
    return {
        category: 'authority',
        action: `Increase the goal round limit above ${limit} or narrow the objective`,
        ownerOnlyReason: 'The explicit owner round limit is binding and is never extended automatically',
        alternativesChecked: ['authorized work within the current round limit'],
        dependentWork: ['All remaining goal work beyond the explicit owner round limit'],
        evidence: [`roundsStarted=${roundsStarted}; explicit owner limit=${limit}`],
        validatedAt: now,
        revision,
    };
}
function goalMessage(attempt, text) {
    return Object.freeze({
        id: attempt.messageId,
        role: 'user',
        content: Object.freeze([{ type: 'text', text }]),
        source: Object.freeze({
            kind: 'goal',
            goalId: attempt.goalId,
            revision: attempt.revision,
            round: attempt.round,
        }),
    });
}
function inboxHasMessage(agent, messageId) {
    if (messageId === undefined)
        return false;
    try {
        const inbox = agent.inbox;
        return (inbox.nextTurn?.some((message) => String(message.id) === messageId) === true ||
            inbox.nextStep?.some((message) => String(message.id) === messageId) === true);
    }
    catch {
        return false;
    }
}
function findGoalMessageIndex(events, attempt) {
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event?.type !== 'user/message')
            continue;
        const data = event.data;
        const source = data.source;
        if (source?.kind !== 'goal')
            continue;
        if (source.goalId !== attempt.goalId ||
            source.revision !== attempt.revision ||
            source.round !== attempt.round)
            continue;
        if (data.id !== attempt.messageId)
            continue;
        return index;
    }
    return -1;
}
function parseToolCallArguments(value) {
    if (typeof value === 'string') {
        try {
            return argsObject(JSON.parse(value));
        }
        catch {
            return undefined;
        }
    }
    return argsObject(value);
}
function canonicalValue(value) {
    if (Array.isArray(value))
        return value.map(canonicalValue);
    if (typeof value === 'object' && value !== null) {
        const sorted = {};
        for (const key of Object.keys(value).sort()) {
            sorted[key] = canonicalValue(value[key]);
        }
        return sorted;
    }
    return value;
}
function canonicalToolArguments(rawArgs) {
    const parsed = parseToolCallArguments(rawArgs);
    if (parsed !== undefined)
        return JSON.stringify(canonicalValue(parsed));
    return typeof rawArgs === 'string' ? rawArgs.trim() : '';
}
const RESOURCE_ARGUMENT_KEYS = [
    'file_path',
    'filePath',
    'path',
    'file',
    'filename',
    'target',
    'target_file',
    'destination',
    'dest',
    'output',
    'output_file',
    'url',
    'uri',
    'resource',
];
function extractToolResource(args) {
    if (args === undefined)
        return undefined;
    for (const key of RESOURCE_ARGUMENT_KEYS) {
        const value = args[key];
        if (typeof value === 'string' && value.trim() !== '')
            return normalizeEffectResource(value);
    }
    const command = typeof args.command === 'string'
        ? args.command
        : typeof args.cmd === 'string'
            ? args.cmd
            : typeof args.script === 'string'
                ? args.script
                : undefined;
    if (command !== undefined) {
        const resources = new Set();
        for (const match of command.matchAll(/(?:^|\s)(?:-Path|--path|--out|--output|-o)\s+["']?([A-Za-z0-9_./\\-]+\.[A-Za-z0-9]+)/giu)) {
            const resource = match[1] === undefined ? '' : normalizeEffectResource(match[1]);
            if (resource !== '')
                resources.add(resource);
        }
        for (const match of command.matchAll(/(?:^|\s)(?:>>?|1>)\s*["']?([A-Za-z0-9_./\\-]+\.[A-Za-z0-9]+)/gu)) {
            const resource = match[1] === undefined ? '' : normalizeEffectResource(match[1]);
            if (resource !== '')
                resources.add(resource);
        }
        if (resources.size > 0)
            return [...resources].sort().join(',');
    }
    // Source scripts named by a shell command are never effect resources.
    return undefined;
}
function toolOperation(name, rawArgs) {
    const args = parseToolCallArguments(rawArgs);
    const resource = extractToolResource(args);
    const canonical = args === undefined ? canonicalToolArguments(rawArgs) : canonicalToolArguments(args);
    const fingerprint = createHash('sha256').update(`${name}\u0000${canonical}`).digest('hex');
    return {
        tool: name,
        ...(resource === undefined ? {} : { resource }),
        fingerprint,
    };
}
function normalizeStoredEffect(value) {
    if (typeof value === 'string' && value.trim() !== '')
        return { tool: value.trim() };
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return undefined;
    const entry = value;
    if (typeof entry.tool !== 'string' || entry.tool.trim() === '')
        return undefined;
    return {
        tool: entry.tool.trim(),
        ...(typeof entry.resource === 'string' && entry.resource.trim() !== ''
            ? { resource: normalizeEffectResource(entry.resource) }
            : {}),
        ...(typeof entry.fingerprint === 'string' && entry.fingerprint.trim() !== ''
            ? { fingerprint: entry.fingerprint.trim() }
            : {}),
    };
}
function effectMayRepeat(effect, candidate) {
    if (effect.tool !== candidate.tool)
        return false;
    if (effect.resource === undefined && effect.fingerprint === undefined)
        return true;
    if (effect.resource !== undefined &&
        candidate.resource !== undefined &&
        effect.resource === candidate.resource)
        return true;
    if (effect.fingerprint !== undefined &&
        candidate.fingerprint !== undefined &&
        effect.fingerprint === candidate.fingerprint)
        return true;
    return false;
}
function resultText(message) {
    const content = message.content;
    if (Array.isArray(content)) {
        return content
            .filter((block) => typeof block === 'object' && block !== null)
            .filter((block) => block.type === 'text' && typeof block.text === 'string')
            .map((block) => block.text ?? '')
            .join(' ')
            .replace(/\s+/gu, ' ')
            .trim();
    }
    return typeof content === 'string' ? content.replace(/\s+/gu, ' ').trim() : '';
}
function analyzeRound(agent, goalMessageIndex, knownEvents) {
    const events = knownEvents ?? sessionEvents(agent);
    let toolCalls = 0;
    let toolErrors = 0;
    let lastAssistant = '';
    const calls = new Map();
    const failed = [];
    const confirmedEffects = [];
    const verifiedResources = new Set();
    const lastModifiedResources = new Map();
    for (let index = Math.max(0, goalMessageIndex); index < events.length; index += 1) {
        const event = events[index];
        if (event === undefined)
            continue;
        if (event.type === 'tool/call') {
            toolCalls += 1;
            const data = event.data;
            if (typeof data.callId === 'string' && typeof data.name === 'string') {
                const canonical = canonicalToolArguments(data.arguments);
                const operation = toolOperation(data.name, data.arguments);
                calls.set(data.callId, {
                    name: data.name,
                    approach: `${data.name}: ${canonical.slice(0, 160) || '{}'}`,
                    effect: operation,
                });
                if (!SAFE_REPLAY_TOOLS.has(data.name) && operation.resource !== undefined) {
                    verifiedResources.delete(operation.resource);
                    lastModifiedResources.set(operation.resource, index);
                }
            }
        }
        else if (event.type === 'tool/result') {
            const message = event.data.message;
            const callId = typeof message.toolCallId === 'string' ? message.toolCallId : undefined;
            const call = callId === undefined ? undefined : calls.get(callId);
            if (message.isError === true) {
                toolErrors += 1;
                const detail = resultText(message).slice(0, 200) || 'tool reported an error without diagnostic text';
                failed.push({
                    approach: call?.approach ?? 'tool action',
                    detail,
                });
            }
            else if (call !== undefined) {
                confirmedEffects.push(`${call.name}(${call.effect.resource ?? 'ok'})`);
                if (SAFE_REPLAY_TOOLS.has(call.name)) {
                    if (call.effect.resource !== undefined) {
                        const lastModified = lastModifiedResources.get(call.effect.resource);
                        if (lastModified === undefined || index > lastModified)
                            verifiedResources.add(call.effect.resource);
                    }
                }
                else if (call.effect.resource !== undefined) {
                    verifiedResources.delete(call.effect.resource);
                    lastModifiedResources.set(call.effect.resource, index);
                }
            }
        }
        else if (event.type === 'assistant/message') {
            const message = event.data.message;
            const text = (message.content ?? [])
                .filter((block) => block.type === 'text')
                .map((block) => block.text ?? '')
                .join(' ')
                .trim();
            if (text.length > 0)
                lastAssistant = text.slice(0, 240);
        }
        else if (event.type === 'turn/end') {
            break;
        }
    }
    const progress = [`tool calls: ${toolCalls}; tool errors: ${toolErrors}`];
    if (confirmedEffects.length > 0) {
        progress.push(`confirmed tool results: ${[...new Set(confirmedEffects)].slice(0, 4).join(', ')}`);
    }
    if (failed.length > 0) {
        progress.push(`failed tool actions: ${failed
            .slice(-2)
            .map((entry) => `${entry.approach} -> ${entry.detail}`)
            .join('; ')}`);
    }
    if (lastAssistant.length > 0)
        progress.push(`unverified model summary: ${lastAssistant}`);
    const lastFailed = failed.at(-1);
    const noObservableProgress = toolCalls === 0 && confirmedEffects.length === 0 && verifiedResources.size === 0;
    return {
        progress,
        verifiedResources: [...verifiedResources],
        ...(lastFailed === undefined
            ? noObservableProgress && lastAssistant.length > 0
                ? {
                    failedApproach: 'no-effect completed round',
                    failureDetail: lastAssistant,
                }
                : {}
            : { failedApproach: lastFailed.approach, failureDetail: lastFailed.detail }),
    };
}
export function inspectAttempt(agent, record) {
    const attempt = record.attempt;
    if (attempt === undefined)
        return undefined;
    const events = trySessionEvents(agent);
    if (events === undefined) {
        return { state: 'unavailable', detail: 'session history is unavailable' };
    }
    const index = findGoalMessageIndex(events, attempt);
    if (index < 0)
        return { state: 'not-admitted' };
    const diagnostics = analyzeRound(agent, index, events);
    for (let cursor = index + 1; cursor < events.length; cursor += 1) {
        const event = events[cursor];
        if (event?.type !== 'turn/end')
            continue;
        const classified = classifyTurnEnd(event.data.reason);
        const effects = inspectUncertainEffects(agent, index, events, {
            includeSuccessful: classified.outcome !== 'completed',
        });
        const settledAt = typeof event.time === 'number'
            ? event.time
            : undefined;
        return {
            state: 'settled',
            outcome: classified.outcome,
            ...(classified.detail === undefined ? {} : { detail: classified.detail }),
            evidence: diagnostics.progress,
            effects,
            verifiedResources: diagnostics.verifiedResources,
            ...(diagnostics.failedApproach === undefined
                ? {}
                : { failedApproach: diagnostics.failedApproach }),
            ...(diagnostics.failureDetail === undefined
                ? {}
                : { failureDetail: diagnostics.failureDetail }),
            ...(settledAt === undefined ? {} : { settledAt }),
            ...(classified.retryAfterMs === undefined ? {} : { retryAfterMs: classified.retryAfterMs }),
        };
    }
    if (agent.status === 'running') {
        return {
            state: 'admitted',
            effects: inspectUncertainEffects(agent, index, events, { includeSuccessful: false }),
        };
    }
    return {
        state: 'settled',
        outcome: 'unknown',
        detail: 'admitted attempt ended without a recorded turn/end',
        evidence: diagnostics.progress,
        effects: inspectUncertainEffects(agent, index, events, { includeSuccessful: true }),
        verifiedResources: diagnostics.verifiedResources,
        ...(diagnostics.failedApproach === undefined
            ? {}
            : { failedApproach: diagnostics.failedApproach }),
        ...(diagnostics.failureDetail === undefined
            ? {}
            : { failureDetail: diagnostics.failureDetail }),
    };
}
export function inspectProgress(agent, goalMessageIndex) {
    return [...analyzeRound(agent, goalMessageIndex).progress];
}
const SAFE_REPLAY_TOOLS = new Set([
    'read',
    'glob',
    'grep',
    'list',
    'list_dir',
    'get_goal',
    'goal_get',
    'update_goal',
    'goal_controller_propose_completion',
    'work_checkpoint',
]);
/** Non-idempotent tool calls from one admitted attempt that need verification. */
function inspectUncertainEffects(agent, goalMessageIndex, knownEvents, options) {
    const events = knownEvents ?? trySessionEvents(agent);
    if (events === undefined)
        return [];
    const calls = new Map();
    const outcome = new Map();
    for (let index = Math.max(0, goalMessageIndex); index < events.length; index += 1) {
        const event = events[index];
        if (event === undefined)
            continue;
        if (event.type === 'tool/call') {
            const data = event.data;
            if (typeof data.callId !== 'string' || typeof data.name !== 'string')
                continue;
            calls.set(data.callId, {
                name: data.name,
                effect: toolOperation(data.name, data.arguments),
            });
        }
        else if (event.type === 'tool/result') {
            const message = event.data.message;
            if (typeof message.toolCallId !== 'string')
                continue;
            outcome.set(message.toolCallId, message.isError !== true
                ? 'ok'
                : typeof message.id === 'string' && message.id.startsWith('interrupted-tool-result')
                    ? 'interrupted'
                    : 'failed');
        }
    }
    const effects = [];
    for (const [callId, call] of calls) {
        // A call whose result never reached the journal may already have executed;
        // treat only a recorded failure as safe to ignore.
        const state = outcome.get(callId);
        if (state === 'failed')
            continue;
        if (SAFE_REPLAY_TOOLS.has(call.name))
            continue;
        if (state === 'ok' && options?.includeSuccessful === false)
            continue;
        effects.push(call.effect);
    }
    return effects;
}
function reconstructUnfinishedAttempt(agent, goal, now, leaseMs) {
    const events = trySessionEvents(agent);
    if (events === undefined)
        return undefined;
    let messageIndex = -1;
    let messageId;
    let messageRound;
    let messageTime;
    let messageTurn;
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event?.type !== 'user/message')
            continue;
        const data = event.data;
        if (data.source?.kind !== 'goal')
            continue;
        if (data.source.goalId !== goal.id || data.source.revision !== goal.revision)
            continue;
        if (typeof data.id !== 'string' || data.id === '')
            return undefined;
        messageIndex = index;
        messageId = data.id;
        messageRound = typeof data.source.round === 'number' ? data.source.round : undefined;
        messageTime =
            typeof event.time === 'number'
                ? event.time
                : undefined;
        for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
            const earlier = events[cursor];
            if (earlier?.type === 'turn/end')
                break;
            if (earlier?.type === 'turn/start') {
                const turn = earlier.data.turn;
                if (typeof turn === 'number')
                    messageTurn = turn;
                break;
            }
        }
        break;
    }
    if (messageIndex < 0 || messageId === undefined)
        return undefined;
    for (let cursor = messageIndex + 1; cursor < events.length; cursor += 1) {
        if (events[cursor]?.type === 'turn/end')
            return undefined;
    }
    const admittedAt = messageTime ?? now;
    const attempt = {
        id: `recovered-${messageId}`,
        messageId,
        goalId: goal.id,
        revision: goal.revision,
        round: messageRound ?? Math.max(1, goal.roundsStarted),
        claimedAt: admittedAt,
        leaseExpiresAt: now + leaseMs,
        status: 'admitted',
        admittedAt,
        ...(messageTurn === undefined ? {} : { turn: messageTurn }),
    };
    const effects = inspectUncertainEffects(agent, messageIndex, events, {
        includeSuccessful: true,
    });
    const base = createRecord(agent.id, goal, now);
    return {
        ...base,
        state: 'RUNNING',
        attempt,
        ...(effects.length === 0 ? {} : { uncertainEffects: effects }),
        lastDecision: {
            at: now,
            code: 'attempt-recovered',
            reason: `unfinished admitted round ${attempt.round} reconstructed from the session journal`,
        },
    };
}
/** Recover the last settled goal round's outcome and uncertain effects after record loss. */
function reconstructSettledRound(agent, goal, now, retryDelaysMs = [5000], random = () => 0.5) {
    const events = trySessionEvents(agent);
    if (events === undefined)
        return undefined;
    let messageIndex = -1;
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event?.type !== 'user/message')
            continue;
        const data = event.data;
        if (data.source?.kind === 'goal' &&
            data.source.goalId === goal.id &&
            data.source.revision === goal.revision) {
            messageIndex = index;
            break;
        }
    }
    if (messageIndex < 0)
        return undefined;
    let endEvent;
    for (let index = messageIndex + 1; index < events.length; index += 1) {
        if (events[index]?.type === 'turn/end') {
            endEvent = events[index];
            break;
        }
    }
    if (endEvent === undefined)
        return undefined;
    const reason = endEvent.data.reason;
    const classified = classifyTurnEnd(reason);
    const endedAt = typeof endEvent.time === 'number'
        ? endEvent.time
        : now;
    const safeEndedAt = Number.isFinite(endedAt) && Math.abs(endedAt) <= 8_640_000_000_000_000 ? endedAt : now;
    const base = createRecord(agent.id, goal, now);
    const diagnostics = analyzeRound(agent, messageIndex, events);
    const outcome = classified.outcome;
    const effects = inspectUncertainEffects(agent, messageIndex, events, {
        includeSuccessful: outcome !== 'completed',
    });
    const historyEffects = reconstructHistoryUncertainEffects(events, goal);
    for (const effect of historyEffects) {
        if (!effects.some((entry) => JSON.stringify(entry) === JSON.stringify(effect)))
            effects.push(effect);
    }
    const normalizedEffects = effects.filter((effect) => effect.resource === undefined ||
        !diagnostics.verifiedResources.includes(normalizeEffectResource(effect.resource)));
    if (outcome === 'aborted-user') {
        return {
            ...base,
            state: 'PAUSED',
            pausedAt: safeEndedAt,
            stoppedAt: now,
            lastDecision: {
                at: now,
                code: 'owner-stop',
                reason: 'owner Stop recovered from the last settled goal round',
            },
        };
    }
    if (outcome === 'completed') {
        const failed = diagnostics.failedApproach;
        const failureDetail = diagnostics.failureDetail;
        const noEffect = failed?.toLowerCase().includes('no-effect') === true;
        const detail = failureDetail?.trim() ||
            (noEffect ? 'no observable progress or concrete action' : 'tool reported an error');
        return {
            ...base,
            state: 'READY',
            nextDueAt: now,
            progress: diagnostics.progress,
            ...(normalizedEffects.length === 0 ? {} : { uncertainEffects: normalizedEffects }),
            ...(failed === undefined
                ? {}
                : {
                    lastFailureSignature: `${failed.toLowerCase()} \u2192 ${detail.toLowerCase()}`,
                    repeatedFailureCount: 1,
                }),
            nextAction: failed === undefined
                ? `Assess actual progress and take the next concrete step toward the accepted objective at revision ${goal.revision}: ${goal.objective}`
                : `The last round completed but this action failed (${failed}; ${detail}). Inspect the error and adjust the approach before continuing toward revision ${goal.revision}.`,
            lastDecision: {
                at: now,
                code: 'round-recovered',
                reason: 'last settled completed goal round reconstructed from the session journal',
            },
        };
    }
    const delay = retryDelayMs(0, retryDelaysMs, random);
    const retryAfterMs = classified.retryAfterMs;
    const dueAt = retryAfterMs !== undefined && retryAfterMs > 0
        ? safeEndedAt + retryAfterMs
        : safeEndedAt + delay;
    const detail = classified.detail ?? outcome;
    const quotaReset = retryAfterMs !== undefined && retryAfterMs > 0;
    const nextAction = quotaReset
        ? `Provider quota or rate limit resets automatically at ${safeStatusTime(dueAt) ?? 'the scheduled time'}; retry without requesting owner intervention.`
        : outcome === 'max-tokens'
            ? 'Restore working context (compaction or a verified-progress summary) and resume from the last verified progress without repeating completed work.'
            : `Recover from ${outcome} (${detail}): verify persisted state and artifacts, then take a safe corrective step toward revision ${goal.revision}.`;
    return {
        ...base,
        state: 'RETRY_WAIT',
        nextDueAt: dueAt,
        retryCount: 1,
        lastFailureSignature: `${outcome}:${detail.trim().toLowerCase()}`,
        repeatedFailureCount: 1,
        progress: diagnostics.progress,
        nextAction,
        ...(normalizedEffects.length === 0 ? {} : { uncertainEffects: normalizedEffects }),
        lastDecision: {
            at: now,
            code: quotaReset ? 'quota-reset-recovered' : 'round-recovered',
            reason: `last settled ${outcome} goal round reconstructed from the session journal`,
        },
    };
}
function reconstructHistoryUncertainEffects(events, goal) {
    let active = false;
    const open = new Map();
    for (const event of events) {
        if (event.type === 'user/message') {
            const data = event.data;
            if (data.source?.kind === 'goal' &&
                data.source.goalId === goal.id &&
                data.source.revision === goal.revision)
                active = true;
            continue;
        }
        if (!active)
            continue;
        if (event.type === 'tool/call') {
            const data = event.data;
            if (typeof data.callId !== 'string' || typeof data.name !== 'string')
                continue;
            const effect = toolOperation(data.name, data.arguments);
            const safe = SAFE_REPLAY_TOOLS.has(data.name);
            open.set(data.callId, { effect, safe });
        }
        else if (event.type === 'tool/result') {
            const message = event.data.message;
            if (typeof message.toolCallId !== 'string')
                continue;
            const call = open.get(message.toolCallId);
            if (call === undefined)
                continue;
            if (message.isError === true) {
                const interrupted = typeof message.id === 'string' && message.id.startsWith('interrupted-tool-result');
                if (!interrupted)
                    open.delete(message.toolCallId);
            }
            else {
                if (call.safe) {
                    const resource = call.effect.resource;
                    if (resource !== undefined) {
                        for (const [otherId, other] of open) {
                            if (otherId !== message.toolCallId &&
                                !other.safe &&
                                other.effect.resource === resource)
                                open.delete(otherId);
                        }
                    }
                }
                open.delete(message.toolCallId);
            }
        }
    }
    const effects = [];
    for (const call of open.values()) {
        if (call.safe)
            continue;
        if (!effects.some((entry) => JSON.stringify(entry) === JSON.stringify(call.effect)))
            effects.push(call.effect);
    }
    return effects;
}
function argsObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value
        : undefined;
}
/** Detect an explicit owner-requested round limit from goal tool calls in the log. */
export function detectExplicitRoundLimit(events) {
    let explicit;
    let pendingCreateCallId;
    let currentCreateCallId;
    const calls = new Map();
    const limitValue = (value) => {
        return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
    };
    for (const event of events) {
        if (event.type === 'tool/call') {
            const data = event.data;
            let args;
            try {
                args = argsObject(JSON.parse(data.arguments ?? '{}'));
            }
            catch {
                args = undefined;
            }
            if (typeof data.callId !== 'string' || typeof data.name !== 'string')
                continue;
            calls.set(data.callId, { name: data.name, ...(args === undefined ? {} : { args }) });
            if (data.name === 'create_goal')
                pendingCreateCallId = data.callId;
        }
        else if (event.type === 'tool/result') {
            const message = event.data.message;
            if (typeof message.toolCallId === 'string') {
                const call = calls.get(message.toolCallId);
                if (call !== undefined)
                    call.ok = message.isError !== true;
                if (call?.name === 'create_goal' && message.toolCallId === currentCreateCallId) {
                    if (call.ok === true) {
                        explicit = limitValue(call.args?.max_goal_rounds);
                    }
                    else if (call.ok === false && explicit === undefined) {
                        // A journal-confirmed create before an interrupted result already bound the limit.
                        currentCreateCallId = undefined;
                    }
                }
                if (message.toolCallId === pendingCreateCallId && call?.ok !== true) {
                    pendingCreateCallId = undefined;
                }
            }
        }
        else if (event.type === 'goal/change') {
            const data = event.data;
            if (data.operation === 'create') {
                currentCreateCallId = pendingCreateCallId;
                const createCall = currentCreateCallId === undefined ? undefined : calls.get(currentCreateCallId);
                const createOk = createCall?.name === 'create_goal'
                    ? createCall.ok === true
                        ? true
                        : createCall.ok === false
                            ? false
                            : undefined
                    : false;
                if (createOk === true && createCall !== undefined) {
                    explicit = limitValue(createCall.args?.max_goal_rounds);
                }
                else if (createOk === undefined && createCall !== undefined) {
                    // The journal-confirmed goal, not a lost tool result, owns the create params.
                    const journalLimit = data.goal?.maxGoalRounds;
                    const pendingLimit = limitValue(createCall.args?.max_goal_rounds);
                    explicit =
                        pendingLimit !== undefined &&
                            (journalLimit === undefined || journalLimit === pendingLimit)
                            ? pendingLimit
                            : undefined;
                }
                else {
                    explicit = undefined;
                }
                if (createOk === false)
                    currentCreateCallId = undefined;
                // Tie the create_goal result to this creation event and consume the call.
                pendingCreateCallId = undefined;
            }
            else if (data.operation === 'clear' || data.operation === 'complete') {
                explicit = undefined;
                pendingCreateCallId = undefined;
                currentCreateCallId = undefined;
            }
            else if (data.operation === 'edit' &&
                explicit !== undefined &&
                typeof data.goal?.maxGoalRounds === 'number' &&
                data.goal.maxGoalRounds !== explicit) {
                explicit = data.goal.maxGoalRounds;
            }
        }
    }
    return explicit;
}
/** Whether the latest goal round ended with an explicit owner Stop not lifted by resume. */
export function detectOwnerStop(events) {
    const explicitResumes = explicitOwnerResumeIndexes(events);
    let stopActive = false;
    let goalPresent = false;
    let turnHasGoalRound = false;
    for (let index = 0; index < events.length; index += 1) {
        const event = events[index];
        if (event === undefined)
            continue;
        if (event.type === 'turn/start') {
            turnHasGoalRound = false;
        }
        else if (event.type === 'user/message') {
            const source = event.data.source;
            if (source?.kind === 'goal')
                turnHasGoalRound = true;
        }
        else if (event.type === 'turn/end') {
            const reason = event.data.reason;
            if ((goalPresent || turnHasGoalRound) &&
                reason.kind === 'aborted' &&
                reason.reason?.kind === 'user') {
                stopActive = true;
            }
            turnHasGoalRound = false;
        }
        else if (event.type === 'goal/change') {
            const data = event.data;
            const operation = data.operation;
            if (operation === 'clear' || data.goal?.phase === 'complete') {
                goalPresent = false;
                stopActive = false;
            }
            else if (operation === 'create' || operation === 'edit' || operation === 'resume') {
                goalPresent = data.goal?.phase !== 'complete';
                if (operation === 'create' || (operation === 'resume' && explicitResumes.has(index))) {
                    stopActive = false;
                }
            }
            else if (operation === 'pause' || operation === 'block' || operation === 'change') {
                goalPresent = data.goal?.phase !== 'complete';
            }
        }
    }
    return stopActive;
}
/** Explicit owner `/goal resume` transitions, distinguishing confirmed from in-progress commands. */
function scanOwnerResume(events) {
    const runs = new Map();
    const confirmed = new Set();
    const pending = new Set();
    for (let index = 0; index < events.length; index += 1) {
        const event = events[index];
        if (event === undefined)
            continue;
        const type = event?.type;
        if (type === 'command/run') {
            const data = event.data;
            if (typeof data.commandId === 'string' &&
                data.name === 'goal' &&
                data.source?.kind === 'user' &&
                typeof data.args === 'string' &&
                data.args.trim().split(/\s+/u)[0] === 'resume') {
                // A newer explicit owner resume command supersedes older interrupted runs.
                runs.clear();
                runs.set(data.commandId, { id: data.commandId, resumes: [] });
            }
        }
        else if (type === 'goal/change') {
            const data = event.data;
            const operation = data.operation;
            const goalId = typeof data.goal?.id === 'string'
                ? data.goal.id
                : typeof data.ref?.id === 'string'
                    ? data.ref.id
                    : undefined;
            if (operation === 'resume') {
                const run = [...runs.values()].at(-1);
                if (run !== undefined && (run.targetGoalId === undefined || run.targetGoalId === goalId)) {
                    run.resumes.push({ index, ...(goalId === undefined ? {} : { goalId }) });
                    if (goalId !== undefined)
                        run.targetGoalId = goalId;
                }
            }
            else if (operation === 'clear') {
                for (const [id, run] of runs) {
                    if (run.targetGoalId === undefined || goalId === undefined || run.targetGoalId === goalId)
                        runs.delete(id);
                }
            }
            else if (operation === 'complete' || operation === 'create') {
                for (const [id, run] of runs) {
                    if (run.targetGoalId === undefined
                        ? operation === 'complete'
                        : goalId !== undefined && run.targetGoalId !== goalId) {
                        runs.delete(id);
                    }
                }
            }
        }
        else if (type === 'command/done') {
            const data = event.data;
            if (typeof data.commandId !== 'string')
                continue;
            const run = runs.get(data.commandId);
            if (run === undefined)
                continue;
            runs.delete(data.commandId);
            if (data.kind === 'success')
                for (const resume of run.resumes)
                    confirmed.add(resume.index);
        }
    }
    for (const run of runs.values())
        for (const resume of run.resumes)
            pending.add(resume.index);
    const indexes = new Set([...confirmed, ...pending]);
    let goalPresent = false;
    let turnHasGoalRound = false;
    let lastBoundary = -1;
    for (let index = 0; index < events.length; index += 1) {
        const event = events[index];
        if (event === undefined)
            continue;
        if (event.type === 'turn/start')
            turnHasGoalRound = false;
        else if (event.type === 'user/message') {
            const source = event.data.source;
            if (source?.kind === 'goal')
                turnHasGoalRound = true;
        }
        else if (event.type === 'turn/end') {
            const reason = event.data.reason;
            if ((goalPresent || turnHasGoalRound) &&
                reason.kind === 'aborted' &&
                reason.reason?.kind === 'user') {
                lastBoundary = index;
            }
            turnHasGoalRound = false;
        }
        else if (event.type === 'goal/change') {
            const data = event.data;
            if (data.operation === 'clear' || data.goal?.phase === 'complete') {
                goalPresent = false;
                lastBoundary = index;
            }
            else {
                goalPresent = data.goal?.phase !== 'complete';
                if (data.operation === 'pause' || data.operation === 'create')
                    lastBoundary = index;
            }
        }
    }
    let lastConfirmed = -1;
    let lastPending = -1;
    for (const index of confirmed)
        if (index > lastBoundary)
            lastConfirmed = Math.max(lastConfirmed, index);
    for (const index of pending)
        if (index > lastBoundary)
            lastPending = Math.max(lastPending, index);
    return {
        indexes,
        confirmed: lastConfirmed > lastBoundary && lastPending === -1,
        pending: lastPending > lastBoundary && lastPending > lastConfirmed,
    };
}
/** Whether a completed command was an explicit owner `/goal resume`. */
function isOwnerResumeCommand(events, commandId) {
    if (commandId === undefined)
        return false;
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event === undefined || event.type !== 'command/run')
            continue;
        const data = event.data;
        if (data.commandId !== commandId)
            continue;
        return (data.name === 'goal' &&
            data.source?.kind === 'user' &&
            typeof data.args === 'string' &&
            data.args.trim().split(/\s+/u)[0] === 'resume');
    }
    return false;
}
/** Goal resume events bracketed by an explicit owner `/goal resume` command. */
function explicitOwnerResumeIndexes(events) {
    return scanOwnerResume(events).indexes;
}
/** Whether a cold persisted session has a current unfinished goal. */
export function coldSessionHasUnfinishedGoal(events) {
    let current;
    for (const event of events) {
        if (event.type !== 'goal/change')
            continue;
        const data = event.data;
        if (data.operation === 'clear')
            current = undefined;
        else
            current = data.goal;
    }
    return current?.phase === 'active' || current?.phase === 'blocked';
}
function touchGoalChange(state, change) {
    const operation = change.operation;
    if (operation === 'clear') {
        state.lastGoalRevision = undefined;
        return {
            kind: 'owner-clear',
            ...(change.ref === undefined ? {} : { goalId: change.ref.id, revision: change.ref.revision }),
        };
    }
    if (operation === 'pause') {
        return {
            kind: 'owner-pause',
            ...(change.ref === undefined ? {} : { goalId: change.ref.id, revision: change.ref.revision }),
        };
    }
    if (operation === 'resume') {
        return {
            kind: 'owner-resume',
            ...(change.ref === undefined ? {} : { goalId: change.ref.id, revision: change.ref.revision }),
            goalPhase: change.goal?.phase,
        };
    }
    if (operation === 'edit') {
        return {
            kind: 'goal-changed',
            operation: 'edit',
            ...(change.ref === undefined ? {} : { goalId: change.ref.id, revision: change.ref.revision }),
        };
    }
    return {
        kind: 'goal-changed',
        operation,
        ...(change.ref === undefined ? {} : { goalId: change.ref.id, revision: change.ref.revision }),
    };
}
function notificationKind(kind) {
    return (kind === 'worker-event' ||
        kind === 'checkpoint' ||
        kind === 'guard-reset' ||
        kind === 'dependency-cleared' ||
        kind === 'owner-input' ||
        kind === 'owner-message');
}
function subagentSettlementMessage(message) {
    const source = message.source;
    const rawContent = message.content;
    const content = Array.isArray(rawContent)
        ? rawContent
            .filter((block) => typeof block === 'object' &&
            block !== null &&
            block.type === 'text' &&
            typeof block.text === 'string')
            .map((block) => block.text)
            .join('\n')
            .trim()
        : typeof rawContent === 'string'
            ? rawContent.trim()
            : '';
    const summary = typeof source.summary === 'string' ? source.summary.trim() : '';
    const sender = typeof source.senderSessionId === 'string' ? source.senderSessionId : 'unknown';
    const stopReason = typeof source.stopReason === 'string' ? source.stopReason : 'settled';
    return {
        detail: `Parent subagent ${sender} settled (${stopReason}): ${summary}${content.length > 0 ? ` ${content}` : ''}`.slice(0, 1200),
        evidence: [summary, ...(content.length > 0 ? [content.slice(0, 800)] : [])].filter((entry) => entry.length > 0),
    };
}
/** Whether explicit binding fields still target the current goal and its validated dependency. */
function eventBoundToCurrentDependency(event, goal, record) {
    if (goal === undefined)
        return false;
    if (event.goalId !== undefined && event.goalId !== goal.id)
        return false;
    if (event.revision !== undefined && event.revision !== goal.revision)
        return false;
    if (event.dependency !== undefined) {
        const blocker = record?.blocker ?? record?.outstandingDependency;
        if (blocker === undefined || blocker.revision !== goal.revision)
            return false;
        if (typeof event.dependency.action !== 'string')
            return false;
        if (event.dependency.category !== blocker.category ||
            event.dependency.action.trim() !== blocker.action)
            return false;
    }
    return true;
}
function ownerMessageSignature(agent) {
    const events = trySessionEvents(agent);
    if (events === undefined)
        return undefined;
    return events
        .filter((event) => {
        if (event.type !== 'user/message')
            return false;
        const data = event.data;
        return (data?.source?.kind === 'user' ||
            (data?.source?.kind === 'user-question-reply' &&
                typeof data.source.callId === 'string' &&
                (data.source.outcome === undefined || data.source.outcome === 'answered')));
    })
        .map((event) => `${String(event.seq ?? '')}:${JSON.stringify(event.data)}`)
        .join('\n');
}
function reconstructJournalDependency(events, goal) {
    let latest;
    for (const event of events) {
        if (event.type !== 'goal/change')
            continue;
        const data = event.data;
        if (data.operation === 'edit' &&
            latest !== undefined &&
            typeof data.goal?.objective === 'string' &&
            data.goal.objective !== latest.objective) {
            latest = undefined;
        }
        if (data.operation !== 'block' || data.goal?.phase !== 'blocked')
            continue;
        if (data.goal.id !== undefined && data.goal.id !== goal.id)
            continue;
        if (data.goal.blockedReason?.code !== 'owner-action-required')
            continue;
        if (typeof data.goal.blockedReason.message !== 'string')
            continue;
        latest = {
            message: data.goal.blockedReason.message,
            objective: typeof data.goal.objective === 'string' ? data.goal.objective : goal.objective,
            revision: typeof data.goal.revision === 'number' ? data.goal.revision : goal.revision,
            time: typeof event.time === 'number' ? event.time : (goal.updatedAt ?? Date.now()),
        };
    }
    if (latest === undefined || latest.objective !== goal.objective)
        return undefined;
    const blocker = restoreOwnerBlocker({
        ...goal,
        phase: 'blocked',
        blockedReason: { code: 'owner-action-required', message: latest.message },
    }, latest.time, latest.time);
    return { ...blocker, revision: goal.revision };
}
function latestJournalBlockRevision(events, goal) {
    let latest;
    for (const event of events) {
        if (event.type !== 'goal/change')
            continue;
        const data = event.data;
        if (data.operation !== 'block' || data.goal?.phase !== 'blocked')
            continue;
        if (data.goal.id !== undefined && data.goal.id !== goal.id)
            continue;
        const revision = typeof data.goal.revision === 'number' ? data.goal.revision : undefined;
        if (revision !== undefined && (latest === undefined || revision > latest))
            latest = revision;
    }
    return latest;
}
function objectiveEditedSinceRecord(events, goal, previous) {
    if (previous.objective !== goal.objective)
        return true;
    let start = 0;
    for (let index = 0; index < events.length; index += 1) {
        const event = events[index];
        if (event?.type !== 'goal/change')
            continue;
        const data = event.data;
        const id = data.goal?.id ?? data.ref?.id;
        if (id !== undefined && id !== goal.id)
            continue;
        const revision = data.goal?.revision ?? data.ref?.revision;
        if (revision === previous.revision)
            start = index + 1;
    }
    let objective = previous.objective;
    for (let index = start; index < events.length; index += 1) {
        const event = events[index];
        if (event?.type !== 'goal/change')
            continue;
        const data = event.data;
        const id = data.goal?.id ?? data.ref?.id;
        if (id !== undefined && id !== goal.id)
            continue;
        if (typeof data.goal?.objective !== 'string')
            continue;
        const next = data.goal.objective;
        if (data.operation === 'edit' && next !== objective)
            return true;
        objective = next;
    }
    return objective !== goal.objective;
}
function ownerBlockIsStale(events, goal) {
    let lastIndex = -1;
    let blockObjective;
    let blockGoalId;
    for (let index = 0; index < events.length; index += 1) {
        const event = events[index];
        if (event?.type !== 'goal/change')
            continue;
        const data = event.data;
        if (data.operation !== 'block' || data.goal?.phase !== 'blocked')
            continue;
        const id = data.goal?.id ?? data.ref?.id;
        lastIndex = index;
        blockGoalId = typeof id === 'string' ? id : undefined;
        blockObjective = typeof data.goal?.objective === 'string' ? data.goal.objective : undefined;
    }
    if (lastIndex < 0)
        return false;
    if (blockGoalId !== undefined && blockGoalId !== goal.id)
        return true;
    if (blockObjective !== undefined && blockObjective !== goal.objective)
        return true;
    let objective = blockObjective ?? goal.objective;
    for (let index = lastIndex + 1; index < events.length; index += 1) {
        const event = events[index];
        if (event?.type !== 'goal/change')
            continue;
        const data = event.data;
        const id = data.goal?.id ?? data.ref?.id;
        if (id !== undefined && id !== goal.id)
            continue;
        if (typeof data.goal?.objective !== 'string')
            continue;
        const next = data.goal.objective;
        if (data.operation === 'edit' && next !== objective)
            return true;
        objective = next;
    }
    return objective !== goal.objective;
}
function workspaceFilePath(workspace, ref) {
    if (typeof ref !== 'string' || ref.trim() === '' || ref.includes('\0'))
        return undefined;
    if (isAbsolute(ref))
        return undefined;
    const root = resolve(workspace);
    const absolute = resolve(root, ref);
    const rel = relative(root, absolute);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel))
        return undefined;
    return { absolute, relative: rel.split(sep).join('/') };
}
async function digestMatches(absolute, expected) {
    if (expected === undefined)
        return true;
    if (typeof expected !== 'string' || expected.trim() === '')
        return false;
    const data = await readFile(absolute);
    const actual = createHash('sha256').update(data).digest('hex');
    return (actual ===
        expected
            .trim()
            .replace(/^sha256:/i, '')
            .toLowerCase());
}
const SIMPLE_FILE_CRITERION = /^(?:acceptance objective:\s*)?(?:write|create|save|generate|make|produce|add)\s+(?:the\s+|a\s+|an\s+)?(?:file\s+)?([A-Za-z0-9_./\\-]+\.[A-Za-z0-9]+)(?:\s+only)?\s*$/iu;
function requiredContentTokens(criterion, ref) {
    const tokens = new Set();
    for (const match of criterion.matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/gu)) {
        tokens.add(match[0]);
    }
    for (const match of criterion.matchAll(/["'`]([^"'`]{2,200})["'`]/gu)) {
        const token = match[1]?.trim();
        if (token !== undefined && token.length > 0)
            tokens.add(token);
    }
    const normalizedRef = normalizeEffectResource(ref);
    return [...tokens].filter((token) => !token.includes('/') &&
        !token.includes('\\') &&
        normalizeEffectResource(token) !== normalizedRef);
}
const WORKFLOW_RULES = ['task-review', 'spec-review', 'integration-review'];
function requiredWorkflowObligations(criterion) {
    const trimmed = criterion.trim();
    if (/^(?:without\b|documentation only\b|write documentation only\b)/iu.test(trimmed))
        return [];
    const sentences = trimmed.split(/(?<=[.!?])\s+/u);
    const active = sentences.filter((sentence) => {
        if (/\b(?:explain|describe|document)\s+how\b/iu.test(sentence))
            return false;
        return !/^\s*(?:explain|describe|document|using|following)\b/iu.test(sentence);
    });
    if (active.length === 0)
        return [];
    const text = active.join(' ');
    const rulePattern = /\b(task-review|spec-review|integration-review)\b/giu;
    const mentions = [...text.matchAll(rulePattern)].map((match) => ({
        rule: String(match[1]).toLowerCase(),
        index: match.index ?? 0,
        end: (match.index ?? 0) + match[0].length,
    }));
    const stopWords = new Set([
        ...WORKFLOW_RULES,
        'a',
        'an',
        'the',
        'and',
        'to',
        'for',
        'of',
        'on',
        'task',
        'tasks',
        'required',
        'with',
        'using',
        'by',
        'following',
        'then',
        'run',
        'obtain',
        'get',
        'require',
        'complete',
        'ensure',
        'pass',
        'provide',
        'show',
        'need',
        'perform',
        'execute',
        'finish',
        'deliver',
        'do',
    ]);
    const obligations = [];
    for (let index = 0; index < mentions.length; index += 1) {
        const mention = mentions[index];
        const boundary = mentions[index + 1]?.index ?? text.length;
        let segment = text.slice(mention.index, boundary);
        const sentenceStart = Math.max(text.lastIndexOf('. ', mention.index), text.lastIndexOf('! ', mention.index), text.lastIndexOf('? ', mention.index)) + 1;
        const prefix = text.slice(sentenceStart, mention.index).trim();
        if (prefix.length > 0 &&
            !/\b(?:run|obtain|get|require|complete|ensure|pass|verify|validate|confirm|check|prove|demonstrate|provide|show|need|perform|execute|finish|deliver|do)\b/iu.test(prefix))
            continue;
        let forMatch = /\b(?:for|of|on)\s+/iu.exec(segment);
        if (forMatch === null) {
            const sentenceEndMatch = /[.!?](?:\s|$)/u.exec(text.slice(mention.end));
            const sentenceEnd = sentenceEndMatch === null ? text.length : mention.end + (sentenceEndMatch.index ?? 0);
            const rest = text.slice(mention.end, sentenceEnd);
            const shared = /\b(?:for|of|on)\s+/iu.exec(rest);
            if (shared === null)
                continue;
            const connectors = rest
                .slice(0, shared.index ?? 0)
                .replace(rulePattern, ' ')
                .replace(/\b(?:and|or)\b/giu, ' ')
                .replace(/[^A-Za-z0-9_-]+/gu, '');
            if (connectors.length > 0)
                continue;
            segment = text.slice(mention.end, sentenceEnd);
            forMatch = shared;
        }
        const allTaskIds = [
            ...new Set([...segment.matchAll(/(?<![0-9a-f])[0-9a-f]{16}(?![0-9a-f])/giu)].map((match) => match[0].toLowerCase())),
        ];
        let cursor = (forMatch.index ?? 0) + forMatch[0].length;
        const parsed = [];
        let current;
        const pendingTaskIds = [];
        const parseTaskIds = () => {
            for (;;) {
                const keyword = /^\s*(task|tasks)\b\s*:?\s*/iu.exec(segment.slice(cursor));
                if (keyword === null)
                    break;
                let nextCursor = cursor + keyword[0].length;
                const found = [];
                for (;;) {
                    const id = /^([0-9a-f]{16})(?![0-9a-f])/iu.exec(segment.slice(nextCursor));
                    if (id === null)
                        break;
                    const value = (id[1] ?? '').toLowerCase();
                    if (!found.includes(value))
                        found.push(value);
                    nextCursor += id[0].length;
                    const separator = /^\s*(?:,\s*|and\s+)/iu.exec(segment.slice(nextCursor));
                    if (separator === null)
                        break;
                    const next = /^[0-9a-f]{16}(?![0-9a-f])/iu.exec(segment.slice(nextCursor + separator[0].length));
                    if (next === null)
                        break;
                    nextCursor += separator[0].length;
                }
                if (found.length === 0)
                    break;
                cursor = nextCursor;
                for (const value of found) {
                    if (current !== undefined) {
                        if (!current.taskIds.includes(value))
                            current.taskIds.push(value);
                    }
                    else if (!pendingTaskIds.includes(value)) {
                        pendingTaskIds.push(value);
                    }
                }
            }
        };
        parseTaskIds();
        const first = /^\s*(?:for\s+)?([A-Za-z0-9][A-Za-z0-9._-]*)/iu.exec(segment.slice(cursor));
        if (first === null)
            continue;
        const firstToken = (first[1] ?? '').replace(/[.:;,)\]]+$/u, '').toLowerCase();
        cursor += first[0].length;
        if (firstToken !== 'in' && firstToken.length > 0 && !stopWords.has(firstToken)) {
            current = { change: firstToken, taskIds: [] };
            parsed.push(current);
        }
        for (;;) {
            parseTaskIds();
            const rest = segment.slice(cursor);
            const next = /^\s*(?:(?:,\s*)?(?:and\s+)|(?:for|of|on|in)\s+)([A-Za-z0-9][A-Za-z0-9._-]*)/iu.exec(rest);
            if (next === null)
                break;
            cursor += next[0].length;
            const token = (next[1] ?? '').replace(/[.:;,)\]]+$/u, '').toLowerCase();
            if (token.length === 0 || stopWords.has(token) || /^[0-9a-f]{16}$/iu.test(token))
                break;
            const existing = parsed.find((entry) => entry.change === token);
            if (existing !== undefined) {
                current = existing;
            }
            else {
                current = { change: token, taskIds: [] };
                parsed.push(current);
            }
        }
        if (parsed.length === 0)
            continue;
        if (parsed.length === 1) {
            const only = parsed[0];
            for (const id of [...pendingTaskIds, ...allTaskIds]) {
                if (!only.taskIds.includes(id))
                    only.taskIds.push(id);
            }
        }
        else {
            const alreadyAssigned = new Set(parsed.flatMap((entry) => entry.taskIds));
            const sharedIds = [
                ...new Set([...pendingTaskIds, ...allTaskIds].filter((id) => !alreadyAssigned.has(id))),
            ];
            for (const entry of parsed) {
                for (const id of sharedIds) {
                    if (!entry.taskIds.includes(id))
                        entry.taskIds.push(id);
                }
            }
        }
        for (const entry of parsed) {
            obligations.push({ rule: mention.rule, change: entry.change, taskIds: entry.taskIds });
        }
    }
    return obligations;
}
function workflowCriterionIsPure(criterion, obligations) {
    let residue = criterion.toLowerCase();
    for (const obligation of obligations) {
        const escaped = obligation.change.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
        residue = residue.replace(new RegExp(`(?<![a-z0-9_-])${escaped}(?![a-z0-9_-])`, 'giu'), ' ');
    }
    residue = residue
        .replace(/\b(?:task|spec|integration)-review\b/giu, ' ')
        .replace(/\b[0-9a-f]{16}\b/giu, ' ')
        .replace(/[a-z0-9_./\\-]+\.[a-z0-9]+/giu, ' ')
        .replace(/[^a-z0-9_-]+/giu, ' ');
    const allowed = new Set([
        'a',
        'an',
        'the',
        'and',
        'or',
        'for',
        'of',
        'on',
        'to',
        'in',
        'run',
        'obtain',
        'get',
        'require',
        'complete',
        'ensure',
        'pass',
        'provide',
        'show',
        'need',
        'perform',
        'execute',
        'finish',
        'deliver',
        'task',
        'tasks',
        'required',
        'with',
        'using',
        'by',
        'following',
        'existing',
        'plan',
        'only',
        'review',
        'reviews',
        'result',
        'results',
        'including',
        'file',
        'files',
        'artifact',
        'that',
        'passed',
    ]);
    return residue
        .split(/\s+/u)
        .filter((token) => token.length > 0)
        .every((token) => allowed.has(token));
}
function digestParts(parts) {
    const hash = createHash('sha256');
    for (const part of parts) {
        hash.update(part);
        hash.update('\0');
    }
    return hash.digest('hex');
}
function containsHarnessState(path) {
    return path.split(/[\\/]/u).some((segment) => {
        const lowered = segment.toLowerCase();
        return lowered === '.dsh' || lowered === '.tmp' || lowered === '.tmp-workspace';
    });
}
function declaresSkipSpecs(text) {
    return /^\s*skip_specs\s*:\s*(?:true|True|TRUE)\s*(?:#.*)?$/mu.test(text);
}
/** The Workflows change-artifact digest, used to validate current review records. */
function currentChangeSpecDigest(workspace, change) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(change))
        return undefined;
    try {
        const root = realpathSync(workspace);
        const changeDir = realpathSync(join(root, 'openspec', 'changes', change));
        const rel = relative(root, changeDir);
        if (rel === '' || rel.startsWith('..') || isAbsolute(rel))
            return undefined;
        const files = new Map();
        let skipSpecs = false;
        const walk = (directory, prefix) => {
            for (const entry of readdirSync(directory, { withFileTypes: true })) {
                const name = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
                if (containsHarnessState(name))
                    continue;
                const absolute = join(directory, entry.name);
                if (entry.isDirectory()) {
                    if (name === 'reviews')
                        continue;
                    walk(absolute, name);
                }
                else if (entry.isFile()) {
                    const content = readFileSync(absolute, 'utf8');
                    if (name === '.openspec.yaml')
                        skipSpecs = declaresSkipSpecs(content);
                    files.set(name, content);
                }
            }
        };
        walk(changeDir, '');
        const parts = ['change-artifacts-v1'];
        for (const name of [...files.keys()].sort()) {
            if (name === '.openspec.yaml')
                continue;
            let content = files.get(name) ?? '';
            content = content.replaceAll('\r\n', '\n');
            if (name === 'tasks.md')
                content = content.replace(/^(\s*-\s*)\[[xX]\]/gmu, '$1[ ]');
            parts.push(name, content);
        }
        if (skipSpecs)
            parts.push('skip_specs: true');
        return digestParts(parts);
    }
    catch {
        return undefined;
    }
}
/** The current Workflows review input tree, excluding harness state and the change directory. */
function currentReviewInputTree(workspace, change) {
    try {
        const listed = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
            cwd: workspace,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
        });
        if (listed.status !== 0)
            return undefined;
        const changeDir = `openspec/changes/${change}`;
        const paths = listed.stdout
            .split('\0')
            .filter((path) => path.length > 0 &&
            !containsHarnessState(path) &&
            path !== changeDir &&
            !path.startsWith(`${changeDir}/`))
            .filter((path) => {
            try {
                const info = lstatSync(join(workspace, path));
                return info.isFile() || info.isSymbolicLink();
            }
            catch {
                return false;
            }
        });
        const scratch = mkdtempSync(join(tmpdir(), 'gc-review-tree-'));
        try {
            const env = {
                ...process.env,
                GIT_INDEX_FILE: join(scratch, 'index'),
            };
            if (paths.length > 0) {
                const updated = spawnSync('git', ['update-index', '--add', '-z', '--stdin'], {
                    cwd: workspace,
                    env,
                    input: `${paths.join('\0')}\0`,
                    stdio: ['pipe', 'ignore', 'ignore'],
                });
                if (updated.status !== 0)
                    return undefined;
            }
            const tree = spawnSync('git', ['write-tree'], {
                cwd: workspace,
                env,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
            });
            if (tree.status !== 0)
                return undefined;
            const value = tree.stdout.trim().toLowerCase();
            return /^[0-9a-f]{40}$/u.test(value) ? value : undefined;
        }
        finally {
            rmSync(scratch, { recursive: true, force: true });
        }
    }
    catch {
        return undefined;
    }
}
function currentReviewRecordFresh(workspace, record, rule, change) {
    const digest = typeof record.digest === 'string' ? record.digest.toLowerCase() : undefined;
    if (digest === undefined || !/^[0-9a-f]{64}$/u.test(digest))
        return false;
    const specDigest = currentChangeSpecDigest(workspace, change);
    if (specDigest === undefined)
        return false;
    if (rule === 'spec-review') {
        const reviewed = typeof record.reviewedRevision === 'string' ? record.reviewedRevision : undefined;
        return reviewed?.toLowerCase() === specDigest && digest === specDigest;
    }
    if (rule !== 'task-review' && rule !== 'integration-review')
        return false;
    const reviewedTree = typeof record.reviewedTree === 'string' ? record.reviewedTree.toLowerCase() : undefined;
    if (reviewedTree === undefined || !/^[0-9a-f]{40}$/u.test(reviewedTree))
        return false;
    if (currentReviewInputTree(workspace, change) !== reviewedTree)
        return false;
    if (rule === 'integration-review') {
        return digest === digestParts(['whole-review-worktree-v1', specDigest, reviewedTree]);
    }
    if (record.section !== undefined || record.scope === 'section') {
        const section = typeof record.section === 'string' ? record.section : undefined;
        const title = typeof record.sectionTitle === 'string' ? record.sectionTitle : undefined;
        const covered = Array.isArray(record.reviewedTasks)
            ? record.reviewedTasks.filter((entry) => typeof entry === 'object' &&
                entry !== null &&
                typeof entry.id === 'string' &&
                typeof entry.number === 'string' &&
                typeof entry.text === 'string')
            : [];
        if (section === undefined || title === undefined || covered.length === 0)
            return false;
        covered.sort((left, right) => {
            const leftKey = `${left.id}\u0000${left.number}`;
            const rightKey = `${right.id}\u0000${right.number}`;
            return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
        });
        return (digest ===
            digestParts([
                'section-review-v2',
                section,
                title,
                ...covered.flatMap((task) => [task.id, task.number, task.text]),
                specDigest,
                reviewedTree,
            ]));
    }
    return digest === digestParts(['task-review-snapshot-v2', reviewedTree, specDigest]);
}
function sectionTaskIds(record) {
    const section = typeof record.section === 'string' ? record.section.trim() : '';
    const sectionTitle = typeof record.sectionTitle === 'string' ? record.sectionTitle.trim() : '';
    if (section.length === 0 ||
        sectionTitle.length === 0 ||
        !Array.isArray(record.taskIds) ||
        !Array.isArray(record.reviewedTasks) ||
        record.reviewedTasks.length === 0)
        return undefined;
    const taskIds = record.taskIds.map((entry) => typeof entry === 'string' ? entry.toLowerCase() : '');
    const unique = new Set(taskIds);
    if (taskIds.some((entry) => !/^[0-9a-f]{16}$/u.test(entry)) || unique.size !== taskIds.length)
        return undefined;
    const covered = new Set();
    for (const entry of record.reviewedTasks) {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry))
            return undefined;
        const task = entry;
        if (typeof task.id !== 'string' ||
            typeof task.number !== 'string' ||
            typeof task.text !== 'string' ||
            !/^[0-9a-f]{16}$/u.test(task.id.toLowerCase()))
            return undefined;
        covered.add(task.id.toLowerCase());
    }
    if (covered.size !== unique.size || [...unique].some((id) => !covered.has(id)))
        return undefined;
    return { section, sectionTitle, taskIds };
}
function taskRecordPassesShape(record, rule, change) {
    const recordRule = typeof record.rule === 'string'
        ? record.rule
        : typeof record.definition === 'string'
            ? record.definition
            : undefined;
    if (recordRule !== rule || record.change !== change || record.verdict !== 'PASS')
        return false;
    if (!Array.isArray(record.findings))
        return false;
    return !record.findings.some((entry) => {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry))
            return true;
        const finding = entry;
        return finding.severity !== 'P1' || finding.class === 'spec-conformance';
    });
}
/** Mechanical verification of current workspace artifact and Workflows PASS-record evidence. */
export async function verifyMechanicalEvidence(input) {
    const missing = [];
    let lastWorkflowCoveredIds = [];
    let lastWorkflowRule;
    let lastWorkflowChange;
    const readWorkflowEvidence = async (absolute, relativePath, _criterion) => {
        try {
            const info = await stat(absolute);
            if (!info.isFile() || info.size === 0 || info.size > 8 * 1024 * 1024)
                return false;
            const parsed = JSON.parse(await readFile(absolute, 'utf8'));
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
                return false;
            const record = parsed;
            if (record.verdict !== 'PASS')
                return false;
            const rawRule = typeof record.rule === 'string' && record.rule.trim().length > 0
                ? record.rule.trim()
                : typeof record.definition === 'string' && record.definition.trim().length > 0
                    ? record.definition.trim()
                    : undefined;
            const rule = rawRule?.toLowerCase();
            const change = typeof record.change === 'string' && record.change.trim().length > 0
                ? record.change.trim()
                : undefined;
            if (rule === undefined || change === undefined)
                return false;
            if (typeof record.digest !== 'string' ||
                !/^[0-9a-f]{64}$/iu.test(record.digest) ||
                typeof record.time !== 'string' ||
                record.time.trim().length === 0 ||
                typeof record.target !== 'object' ||
                record.target === null ||
                Array.isArray(record.target) ||
                typeof record.target.provider !== 'string' ||
                record.target.provider.trim().length === 0)
                return false;
            if (!Array.isArray(record.findings))
                return false;
            for (const finding of record.findings) {
                if (typeof finding !== 'object' || finding === null || Array.isArray(finding))
                    return false;
                const entry = finding;
                if (entry.severity !== 'P1' || entry.class === 'spec-conformance')
                    return false;
            }
            if (rule !== 'task-review' &&
                Array.isArray(record.conformance) &&
                record.conformance.some((entry) => typeof entry !== 'object' ||
                    entry === null ||
                    entry.status !== 'met'))
                return false;
            const parts = relativePath.split('/');
            const taskIds = Array.isArray(record.taskIds)
                ? record.taskIds.filter((entry) => typeof entry === 'string')
                : [];
            const explicitTaskId = typeof record.taskId === 'string' ? record.taskId : undefined;
            let coveredIds = [];
            if (parts[0] === '.dsh' && parts[1] === 'workflows' && parts[2] === 'records') {
                if (parts[3] !== rule || parts[4] !== change)
                    return false;
                if (rule === 'task-review') {
                    if (record.scope !== 'task' && record.scope !== 'section')
                        return false;
                    if (parts[5] !== 'tasks' || parts.length !== 7 || !parts[6]?.endsWith('.json'))
                        return false;
                    const pathTaskId = parts[6].slice(0, -'.json'.length);
                    if (!/^[0-9a-f]{16}$/iu.test(pathTaskId) || explicitTaskId !== pathTaskId)
                        return false;
                    const sectionData = sectionTaskIds(record);
                    if (record.scope === 'section' ||
                        record.section !== undefined ||
                        record.sectionTitle !== undefined) {
                        if (sectionData === undefined)
                            return false;
                        coveredIds = sectionData.taskIds;
                    }
                    else {
                        if (taskIds.length > 0 &&
                            (taskIds.length !== 1 || taskIds[0]?.toLowerCase() !== pathTaskId.toLowerCase()))
                            return false;
                        coveredIds = [pathTaskId];
                    }
                }
                else if (rule === 'spec-review') {
                    if (record.scope !== 'whole' || record.phase !== 'spec')
                        return false;
                    if (parts[5] !== 'spec.json' || parts.length !== 6)
                        return false;
                }
                else if (record.scope !== 'whole') {
                    return false;
                }
            }
            else if (parts[0] === 'openspec' &&
                parts[1] === 'changes' &&
                parts[3] === 'reviews' &&
                parts.length === 5 &&
                parts[4]?.endsWith('.json')) {
                if (parts[2] !== change || record.scope !== 'task')
                    return false;
                const pathTaskId = parts[4].slice(0, -'.json'.length);
                if (explicitTaskId !== pathTaskId || rule !== 'task-review')
                    return false;
                const tasksDir = join(input.workspace, '.dsh', 'workflows', 'records', rule, change, 'tasks');
                const readLocal = async (file) => {
                    try {
                        const parsedLocal = JSON.parse(await readFile(file, 'utf8'));
                        return typeof parsedLocal === 'object' &&
                            parsedLocal !== null &&
                            !Array.isArray(parsedLocal)
                            ? parsedLocal
                            : undefined;
                    }
                    catch {
                        return undefined;
                    }
                };
                const matchesPortable = (local) => {
                    if (!taskRecordPassesShape(local, rule, change))
                        return false;
                    if (local.digest !== record.digest)
                        return false;
                    if (record.worktreeDigest !== undefined && local.worktreeDigest !== record.worktreeDigest)
                        return false;
                    if (local.time !== record.time)
                        return false;
                    const localTarget = local.target;
                    const recordTarget = record.target;
                    if (localTarget === undefined ||
                        localTarget.provider !== recordTarget.provider ||
                        localTarget.model !== recordTarget.model ||
                        localTarget.reasoningEffort !== recordTarget.reasoningEffort)
                        return false;
                    if (local.section !== undefined ||
                        local.sectionTitle !== undefined ||
                        local.scope === 'section') {
                        const data = sectionTaskIds(local);
                        return data?.taskIds.includes(pathTaskId.toLowerCase()) === true;
                    }
                    if (local.scope !== 'task' || local.taskId !== pathTaskId)
                        return false;
                    return (!Array.isArray(local.taskIds) ||
                        (local.taskIds.length === 1 &&
                            typeof local.taskIds[0] === 'string' &&
                            local.taskIds[0].toLowerCase() === pathTaskId.toLowerCase()));
                };
                let local = await readLocal(join(tasksDir, `${pathTaskId}.json`));
                if (local === undefined || !matchesPortable(local)) {
                    let entries = [];
                    try {
                        entries = (await readdir(join(tasksDir), { withFileTypes: true }))
                            .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
                            .map((entry) => entry.name);
                    }
                    catch {
                        entries = [];
                    }
                    const matches = [];
                    for (const entry of entries) {
                        const candidate = await readLocal(join(tasksDir, entry));
                        if (candidate !== undefined && matchesPortable(candidate))
                            matches.push(candidate);
                    }
                    if (matches.length !== 1)
                        return false;
                    local = matches[0];
                }
                if (record.digest !== local.digest)
                    return false;
                record.reviewedTree = local.reviewedTree;
                record.reviewedRevision = local.reviewedRevision;
                record.digest = local.digest;
                record.scope = local.scope;
                record.taskId = local.taskId;
                record.section = local.section;
                record.sectionTitle = local.sectionTitle;
                record.reviewedTasks = local.reviewedTasks;
                record.worktreeDigest = local.worktreeDigest;
                coveredIds = [pathTaskId.toLowerCase()];
            }
            else {
                return false;
            }
            if (!currentReviewRecordFresh(input.workspace, record, rule, change))
                return false;
            lastWorkflowCoveredIds = rule === 'task-review' ? coveredIds : [];
            lastWorkflowRule = rule;
            lastWorkflowChange = change.toLowerCase();
            return true;
        }
        catch {
            return false;
        }
    };
    const mechanicalGaps = [];
    const semanticNeeded = [];
    for (const criterion of input.criteria) {
        let covered = false;
        const simpleFile = SIMPLE_FILE_CRITERION.exec(criterion.trim());
        const obligations = simpleFile === null ? requiredWorkflowObligations(criterion) : [];
        if (simpleFile === null && obligations.length > 0) {
            const coveredIdsByRule = new Map();
            for (const entry of input.evidence) {
                if (entry.current === false)
                    continue;
                if (entry.revision !== undefined && entry.revision !== input.goal.revision)
                    continue;
                if (entry.criterion.trim() !== criterion.trim())
                    continue;
                if (entry.evidence.trim().length < 4)
                    continue;
                if (entry.kind !== 'workflow')
                    continue;
                const path = workspaceFilePath(input.workspace, entry.ref);
                if (path === undefined ||
                    (!path.relative.startsWith('.dsh/workflows/records/') &&
                        !/^openspec\/changes\/[^/]+\/reviews\/[0-9a-f]{16}\.json$/u.test(path.relative)))
                    continue;
                if (!(await digestMatches(path.absolute, entry.digest)))
                    continue;
                lastWorkflowCoveredIds = [];
                lastWorkflowRule = undefined;
                lastWorkflowChange = undefined;
                if (!(await readWorkflowEvidence(path.absolute, path.relative, criterion)))
                    continue;
                if (lastWorkflowRule === undefined || lastWorkflowChange === undefined)
                    continue;
                const key = `${lastWorkflowRule}:${lastWorkflowChange}`;
                if (!obligations.some((entry) => `${entry.rule}:${entry.change}` === key))
                    continue;
                const ids = coveredIdsByRule.get(key) ?? new Set();
                for (const id of lastWorkflowCoveredIds)
                    ids.add(id.toLowerCase());
                coveredIdsByRule.set(key, ids);
            }
            const obligationsCovered = obligations.every((entry) => {
                const key = `${entry.rule}:${entry.change}`;
                if (!coveredIdsByRule.has(key))
                    return false;
                if (entry.rule !== 'task-review' || entry.taskIds.length === 0)
                    return true;
                return entry.taskIds.every((id) => coveredIdsByRule.get(key)?.has(id.toLowerCase()) === true);
            });
            if (!obligationsCovered) {
                mechanicalGaps.push(criterion);
            }
            else if (workflowCriterionIsPure(criterion, obligations)) {
                covered = true;
            }
            else {
                semanticNeeded.push(criterion);
            }
        }
        else if (simpleFile === null) {
            let hasFileEvidence = false;
            let invalidFileEvidence = false;
            for (const entry of input.evidence) {
                if (entry.current === false)
                    continue;
                if (entry.revision !== undefined && entry.revision !== input.goal.revision)
                    continue;
                if (entry.criterion.trim() !== criterion.trim())
                    continue;
                if (entry.evidence.trim().length < 4)
                    continue;
                if (entry.kind !== 'file')
                    continue;
                hasFileEvidence = true;
                const path = workspaceFilePath(input.workspace, entry.ref);
                if (path === undefined) {
                    invalidFileEvidence = true;
                    continue;
                }
                try {
                    const info = await stat(path.absolute);
                    if (!info.isFile() ||
                        info.size === 0 ||
                        info.size > 8 * 1024 * 1024 ||
                        !(await digestMatches(path.absolute, entry.digest))) {
                        invalidFileEvidence = true;
                        continue;
                    }
                    const tokens = requiredContentTokens(criterion, path.relative);
                    const semanticRemoval = /\b(?:remove|delete|replace|keeping|preserve|preserving|exactly\s+one)\b/iu.test(criterion);
                    if (tokens.length > 0 && !semanticRemoval) {
                        const content = (await readFile(path.absolute)).toString('utf8');
                        if (tokens.some((token) => !content.includes(token)))
                            invalidFileEvidence = true;
                    }
                }
                catch {
                    invalidFileEvidence = true;
                }
            }
            if (hasFileEvidence && invalidFileEvidence)
                mechanicalGaps.push(criterion);
            else
                semanticNeeded.push(criterion);
        }
        else {
            const expectedRef = (simpleFile[1] ?? '').replaceAll('\\', '/').toLowerCase();
            for (const entry of input.evidence) {
                if (entry.current === false)
                    continue;
                if (entry.revision !== undefined && entry.revision !== input.goal.revision)
                    continue;
                if (entry.criterion.trim() !== criterion.trim())
                    continue;
                if (entry.evidence.trim().length < 4)
                    continue;
                if (entry.kind !== 'file')
                    continue;
                const ref = typeof entry.ref === 'string' ? entry.ref.replaceAll('\\', '/').toLowerCase() : '';
                if (ref.length === 0 || ref !== expectedRef)
                    continue;
                const path = workspaceFilePath(input.workspace, entry.ref);
                if (path === undefined)
                    continue;
                try {
                    const info = await stat(path.absolute);
                    if (!info.isFile() || info.size === 0 || info.size > 8 * 1024 * 1024)
                        continue;
                    if (!(await digestMatches(path.absolute, entry.digest)))
                        continue;
                    covered = true;
                    break;
                }
                catch { }
            }
            if (!covered)
                mechanicalGaps.push(criterion);
        }
        if (!covered)
            missing.push(criterion);
    }
    return missing.length === 0
        ? { verified: true }
        : {
            verified: false,
            missing,
            ...(mechanicalGaps.length > 0 ? { mechanicalGaps } : {}),
            ...(semanticNeeded.length > 0 ? { semanticNeeded } : {}),
        };
}
export class GoalControllerRuntime {
    host;
    deps;
    config;
    states = new Map();
    storePromise;
    storeOpening;
    store;
    verifyingProposals = new Set();
    stopped = false;
    now;
    random;
    nextId;
    setTimer;
    clearTimer;
    discoveryServices;
    discoveryInFlight = false;
    discoveryComplete = false;
    discoveryFailures = 0;
    discoveryTimer;
    constructor(host, config = {}, deps = {}) {
        this.host = host;
        this.deps = deps;
        this.config = resolveConfig(config);
        this.now = deps.now ?? (() => Date.now());
        this.random = deps.random ?? Math.random;
        this.nextId = deps.nextId ?? (() => `gc-${randomUUID()}`);
        this.setTimer =
            deps.setTimer ??
                ((callback, ms) => {
                    const handle = setTimeout(callback, ms);
                    handle.unref?.();
                    return handle;
                });
        this.clearTimer =
            deps.clearTimer ?? ((handle) => clearTimeout(handle));
        if (deps.store !== undefined) {
            this.store = deps.store;
            this.storePromise = Promise.resolve(deps.store);
        }
        else if (deps.storePromise !== undefined) {
            this.storePromise = deps.storePromise;
        }
    }
    async attachStore(store) {
        if (store === undefined)
            return;
        // Prefer the injected store when present.
        if (this.deps.store !== undefined)
            return;
        this.store = store;
    }
    async ensureStore() {
        if (this.store !== undefined)
            return this.store;
        if (this.deps.storeFactory !== undefined) {
            if (this.storeOpening === undefined) {
                this.storeOpening = this.deps.storeFactory().then((opened) => {
                    if (opened !== undefined)
                        this.store = opened;
                    return opened;
                }, (error) => {
                    this.host.logger?.warn?.(`goal-controller: durable record domain unavailable: ${String(error)}`);
                    return undefined;
                });
                void this.storeOpening.finally(() => {
                    this.storeOpening = undefined;
                });
            }
            return this.storeOpening;
        }
        if (this.storePromise !== undefined) {
            this.store = await this.storePromise;
        }
        return this.store;
    }
    /** Attach one live agent and evaluate its durable obligation. */
    async attach(agent) {
        if (this.stopped || !this.config.enabled)
            return;
        if (isSubagent(agent))
            return;
        let state = this.states.get(agent.id);
        let fresh = false;
        if (state === undefined) {
            fresh = true;
            state = {
                agent,
                reading: Promise.resolve(),
                queue: [],
                pumping: false,
                applyingGoalMutation: 0,
                turnHasGoalRound: false,
                pendingOwnerStop: false,
                disposed: false,
            };
            this.states.set(agent.id, state);
        }
        if (!fresh)
            return;
        this.purgeStaleGoalInbox(agent);
        await this.ensureRecord(state);
        this.pump(state);
        const events = trySessionEvents(agent);
        const ownerStopped = events !== undefined && detectOwnerStop(events);
        if (ownerStopped)
            state.pendingOwnerStop = true;
        const schedule = () => {
            // Admission is recomputed inside the serialized evaluation from the current record.
            this.enqueue(state, { event: { kind: 'startup' } });
        };
        // agent/created is awaited before the new Agent's session announcement completes;
        // defer the first evaluation one turn so dispatch never races that boundary.
        const handle = setTimeout(schedule, 0);
        handle.unref?.();
    }
    detach(agentId) {
        const state = this.states.get(agentId);
        if (state === undefined)
            return;
        state.disposed = true;
        if (state.timer !== undefined)
            this.clearTimer(state.timer);
        this.states.delete(agentId);
    }
    /** Remove goal messages restored from a previous process before claiming a fresh intent. */
    purgeStaleGoalInbox(agent) {
        try {
            const inbox = agent.inbox;
            if (typeof inbox.remove !== 'function')
                return;
            for (const message of [...(inbox.nextTurn ?? []), ...(inbox.nextStep ?? [])]) {
                if (message.source?.kind === 'goal' && message.id !== undefined)
                    inbox.remove(message.id);
            }
        }
        catch {
            // Disposed agents fail open.
        }
    }
    dispose() {
        this.stopped = true;
        if (this.discoveryTimer !== undefined)
            this.clearTimer(this.discoveryTimer);
        this.discoveryTimer = undefined;
        for (const state of this.states.values()) {
            state.disposed = true;
            if (state.timer !== undefined)
                this.clearTimer(state.timer);
        }
        this.states.clear();
        void this.store?.close?.().catch(() => undefined);
    }
    readGoal(agent) {
        try {
            return this.host.goals.get(agent);
        }
        catch {
            return undefined;
        }
    }
    async ensureRecord(state) {
        if (state.record !== undefined)
            return;
        const store = await this.ensureStore();
        if (store === undefined)
            return;
        try {
            const stored = store.get(state.agent.id);
            if (stored !== undefined &&
                validatePersistedRecord(stored) &&
                stored.sessionId === state.agent.id) {
                state.record = stored;
            }
            else if (stored !== undefined) {
                this.host.logger?.warn?.(`goal-controller: discarded invalid or foreign execution record for ${state.agent.id}`);
                try {
                    await store.delete(state.agent.id);
                }
                catch { }
            }
        }
        catch (error) {
            this.host.logger?.warn?.(`goal-controller: could not read execution record: ${String(error)}`);
        }
    }
    enqueue(state, trigger) {
        if (state.disposed) {
            trigger.resolve?.();
            return;
        }
        state.queue.push(trigger);
        this.pump(state);
    }
    enqueueWait(state, event, options) {
        return new Promise((resolve, reject) => {
            this.enqueue(state, { event, options, resolve, reject });
        });
    }
    pump(state) {
        if (state.pumping || state.disposed)
            return;
        state.pumping = true;
        void (async () => {
            try {
                while (!state.disposed && state.queue.length > 0) {
                    const trigger = state.queue.shift();
                    if (trigger === undefined)
                        break;
                    try {
                        await this.runEvaluation(state, trigger);
                        trigger.resolve?.();
                    }
                    catch (error) {
                        this.host.logger?.warn?.(`goal-controller: evaluation failed: ${String(error)}`);
                        trigger.reject?.(error);
                    }
                }
            }
            finally {
                state.pumping = false;
                if (!state.disposed && state.queue.length > 0)
                    this.pump(state);
            }
        })();
    }
    scheduleTimer(state, at) {
        if (state.timer !== undefined) {
            this.clearTimer(state.timer);
            state.timer = undefined;
        }
        if (at === undefined || state.disposed)
            return;
        const delay = Math.max(0, at - this.now());
        state.timer = this.setTimer(() => {
            state.timer = undefined;
            this.enqueue(state, { event: { kind: 'timer' } });
        }, delay);
    }
    nextWakeAt(record) {
        const now = this.now();
        if (record.state === 'PAUSED') {
            if (record.pendingGoalAction !== undefined && record.nextDueAt !== undefined)
                return record.nextDueAt;
            if (record.lastDecision.code === 'owner-resume-pending')
                return now + this.config.reconcileIntervalMs;
            return undefined;
        }
        if (record.state === 'COMPLETED')
            return undefined;
        if (record.verification !== undefined && record.verification.result === undefined) {
            return now + this.config.reconcileIntervalMs;
        }
        if (record.state === 'RETRY_WAIT') {
            const due = record.nextDueAt ?? now;
            return Math.min(due, now + this.config.reconcileIntervalMs);
        }
        if (record.state === 'RUNNING') {
            const lease = record.attempt?.leaseExpiresAt;
            const pendingBlockerDue = record.pendingBlockerCheck?.nextDueAt;
            const due = Math.min(lease ?? now + this.config.reconcileIntervalMs, now + this.config.reconcileIntervalMs, pendingBlockerDue !== undefined && pendingBlockerDue > now
                ? pendingBlockerDue
                : now + this.config.reconcileIntervalMs);
            return due > now ? due : now + this.config.reconcileIntervalMs;
        }
        if (record.state === 'WAITING_USER') {
            // Periodic re-evaluation only when a structured dependency resolver exists.
            if (record.pendingWorkerEvidence !== undefined &&
                this.deps.independentWorkCheck !== undefined) {
                const retryAt = record.pendingWorkerEvidence.reduce((earliest, entry) => entry.retryAt !== undefined && (earliest === undefined || entry.retryAt < earliest)
                    ? entry.retryAt
                    : earliest, undefined);
                if (retryAt !== undefined)
                    return Math.min(now + this.config.reconcileIntervalMs, retryAt);
                return now + this.config.reconcileIntervalMs;
            }
            return this.deps.resolveBlocker === undefined
                ? undefined
                : now + this.config.reconcileIntervalMs;
        }
        if (record.state === 'READY')
            return record.nextDueAt ?? now;
        return undefined;
    }
    async runEvaluation(state, trigger) {
        const agent = state.agent;
        if (state.disposed || this.host.agents.get(agent.id) !== agent)
            return;
        const now = this.now();
        await this.ensureRecord(state);
        let goal;
        try {
            goal = this.host.goals.get(agent);
        }
        catch (error) {
            this.host.logger?.warn?.(`goal-controller: goal service read failed: ${String(error)}`);
            this.scheduleTimer(state, now + this.config.reconcileIntervalMs);
            return;
        }
        let storedRecord = state.record;
        let previousRecord = storedRecord;
        const pendingEvents = previousRecord?.pendingGoalAction !== undefined ? trySessionEvents(agent) : undefined;
        const pendingStopConfirmed = previousRecord?.pendingGoalAction !== undefined &&
            pendingEvents !== undefined &&
            detectOwnerStop(pendingEvents);
        if (previousRecord?.pendingGoalAction !== undefined && pendingEvents === undefined) {
            if (trigger.event.kind === 'worker-event' &&
                goal !== undefined &&
                (trigger.event.goalId === undefined || trigger.event.goalId === goal.id) &&
                (trigger.event.revision === undefined || trigger.event.revision === goal.revision) &&
                (trigger.event.attemptId === undefined ||
                    trigger.event.attemptId === previousRecord.attempt?.id) &&
                trigger.event.technicalWaitUntil !== undefined &&
                trigger.event.technicalWaitUntil > now) {
                const updated = {
                    ...previousRecord,
                    technicalWaitUntil: Math.max(previousRecord.technicalWaitUntil ?? 0, trigger.event.technicalWaitUntil),
                };
                state.record = updated;
                state.persistPending = true;
                const store = await this.ensureStore();
                if (store !== undefined) {
                    try {
                        await store.put(updated);
                        state.persistPending = false;
                    }
                    catch { }
                }
            }
            const pendingDue = previousRecord.nextDueAt;
            this.scheduleTimer(state, pendingDue !== undefined && pendingDue > now
                ? pendingDue
                : now + this.config.reconcileIntervalMs);
            return;
        }
        if (pendingStopConfirmed &&
            previousRecord?.pendingGoalAction?.kind === 'resume' &&
            previousRecord !== undefined) {
            previousRecord = {
                ...previousRecord,
                pendingGoalAction: undefined,
                nextDueAt: undefined,
            };
            storedRecord = previousRecord;
            state.record = previousRecord;
            state.persistPending = true;
        }
        if (previousRecord?.pendingGoalAction?.kind === 'resume' &&
            previousRecord.pendingGoalAction.independent === true &&
            goal !== undefined &&
            pendingEvents !== undefined &&
            objectiveEditedSinceRecord(pendingEvents, goal, previousRecord)) {
            const reset = createRecord(agent.id, goalLike(goal), now, previousRecord.explicitRoundLimit);
            previousRecord =
                goal.phase === 'paused'
                    ? {
                        ...reset,
                        revision: goal.revision,
                        state: 'PAUSED',
                        pausedAt: previousRecord.pausedAt ?? now,
                        ...(previousRecord.stoppedAt === undefined
                            ? {}
                            : { stoppedAt: previousRecord.stoppedAt }),
                        nextDueAt: undefined,
                        nextAction: undefined,
                        lastDecision: {
                            at: now,
                            code: 'objective-edited',
                            reason: 'objective changed while a deferred resume was pending; prior progress invalidated',
                        },
                    }
                    : {
                        ...reset,
                        revision: goal.revision,
                        nextDueAt: now,
                        nextAction: 'The objective changed; evaluate only the current objective and its constraints.',
                        lastDecision: {
                            at: now,
                            code: 'objective-edited',
                            reason: 'objective changed while a deferred resume was pending; prior progress invalidated',
                        },
                    };
            storedRecord = previousRecord;
            state.record = previousRecord;
            state.persistPending = true;
        }
        if (previousRecord?.pendingGoalAction?.kind === 'resume' &&
            previousRecord.pendingGoalAction.independent === true &&
            goal !== undefined &&
            pendingEvents !== undefined &&
            previousRecord.objective === goal.objective &&
            previousRecord.revision !== goal.revision) {
            const blockRevision = latestJournalBlockRevision(pendingEvents, goal);
            const blockedAfterPending = blockRevision !== undefined && blockRevision > previousRecord.revision;
            const objectiveEdited = objectiveEditedSinceRecord(pendingEvents, goal, previousRecord);
            if (blockedAfterPending || objectiveEdited) {
                const restored = goal.phase === 'blocked' &&
                    goal.blockedReason?.code === 'owner-action-required' &&
                    !ownerBlockIsStale(pendingEvents, goal)
                    ? { ...restoreOwnerBlocker(goalLike(goal), now), revision: goal.revision }
                    : objectiveEdited
                        ? undefined
                        : reconstructJournalDependency(pendingEvents, goal);
                previousRecord = {
                    ...previousRecord,
                    revision: goal.revision,
                    state: restored === undefined ? 'READY' : 'WAITING_USER',
                    blocker: restored,
                    outstandingDependency: undefined,
                    verification: undefined,
                    attempt: undefined,
                    pendingGoalAction: undefined,
                    nextDueAt: restored === undefined ? now : undefined,
                    nextAction: restored === undefined ? previousRecord.nextAction : undefined,
                    lastDecision: {
                        at: now,
                        code: restored === undefined ? 'deferred-resume-invalidated' : 'waiting-user',
                        reason: restored === undefined
                            ? 'deferred resume was invalidated by newer journal state; re-evaluating under current dependency'
                            : 'deferred resume cancelled by a newer block; restored the current owner dependency',
                    },
                };
            }
            else {
                previousRecord = {
                    ...previousRecord,
                    revision: goal.revision,
                    blocker: previousRecord.blocker === undefined
                        ? undefined
                        : { ...previousRecord.blocker, revision: goal.revision },
                    outstandingDependency: previousRecord.outstandingDependency === undefined
                        ? undefined
                        : { ...previousRecord.outstandingDependency, revision: goal.revision },
                };
            }
            storedRecord = previousRecord;
            state.record = previousRecord;
            state.persistPending = true;
        }
        if (previousRecord?.pendingGoalAction?.kind === 'pause' &&
            goal !== undefined &&
            goal.phase === 'active' &&
            !pendingStopConfirmed &&
            pendingEvents !== undefined) {
            const restore = previousRecord.restoreMaxGoalRounds;
            const needsRestore = restore !== undefined && goal.maxGoalRounds !== restore;
            previousRecord = {
                ...previousRecord,
                pendingGoalAction: needsRestore ? { kind: 'edit-cap', maxGoalRounds: restore } : undefined,
                restoreMaxGoalRounds: undefined,
                nextDueAt: needsRestore ? previousRecord.nextDueAt : undefined,
            };
            storedRecord = previousRecord;
            state.record = previousRecord;
            state.persistPending = true;
        }
        if (storedRecord?.pendingGoalAction !== undefined &&
            goal !== undefined &&
            storedRecord.goalId !== goal.id) {
            previousRecord = {
                ...storedRecord,
                pendingGoalAction: undefined,
                pendingWorkerEvidence: undefined,
                restoreMaxGoalRounds: undefined,
                nextDueAt: undefined,
            };
            state.record = previousRecord;
            state.persistPending = true;
        }
        if (previousRecord?.pendingGoalAction !== undefined &&
            goal !== undefined &&
            previousRecord.goalId === goal.id) {
            const deferredAction = previousRecord.pendingGoalAction;
            storedRecord = previousRecord;
            const pendingTriggerBound = (trigger.event.goalId === undefined || trigger.event.goalId === goal.id) &&
                (trigger.event.revision === undefined || trigger.event.revision === goal.revision) &&
                (trigger.event.attemptId === undefined ||
                    trigger.event.attemptId === storedRecord.attempt?.id);
            if (storedRecord.nextDueAt !== undefined && storedRecord.nextDueAt > now) {
                if (pendingTriggerBound &&
                    trigger.event.kind === 'worker-event' &&
                    trigger.event.technicalWaitUntil !== undefined) {
                    const wait = Math.max(storedRecord.technicalWaitUntil ?? 0, trigger.event.technicalWaitUntil);
                    if (wait > now && wait !== storedRecord.technicalWaitUntil) {
                        const updated = { ...storedRecord, technicalWaitUntil: wait };
                        state.record = updated;
                        state.persistPending = true;
                        const store = await this.ensureStore();
                        if (store !== undefined) {
                            try {
                                await store.put(updated);
                                state.persistPending = false;
                            }
                            catch (error) {
                                this.host.logger?.warn?.(`goal-controller: could not persist technical wait: ${String(error)}`);
                            }
                        }
                    }
                }
                this.scheduleTimer(state, storedRecord.nextDueAt);
                return;
            }
            const persistDeferred = async (record) => {
                state.record = record;
                state.persistPending = true;
                const store = await this.ensureStore();
                if (store === undefined)
                    return;
                try {
                    await store.put(record);
                    state.persistPending = false;
                }
                catch (error) {
                    this.host.logger?.warn?.(`goal-controller: could not persist deferred goal projection: ${String(error)}`);
                }
            };
            if (deferredAction.kind === 'edit-cap') {
                const currentEvents = trySessionEvents(agent);
                if (currentEvents === undefined) {
                    const incomingWait = pendingTriggerBound && trigger.event.kind === 'worker-event'
                        ? trigger.event.technicalWaitUntil
                        : undefined;
                    if (incomingWait !== undefined && incomingWait > now) {
                        await persistDeferred({
                            ...storedRecord,
                            technicalWaitUntil: Math.max(storedRecord.technicalWaitUntil ?? 0, incomingWait),
                            nextDueAt: now + this.config.reconcileIntervalMs,
                        });
                    }
                    this.scheduleTimer(state, now + this.config.reconcileIntervalMs);
                    return;
                }
                const explicitLimit = detectExplicitRoundLimit(currentEvents);
                if (explicitLimit !== undefined && deferredAction.maxGoalRounds > explicitLimit) {
                    await persistDeferred({
                        ...storedRecord,
                        pendingGoalAction: undefined,
                        nextDueAt: undefined,
                    });
                    this.enqueue(state, { event: { kind: 'reconcile' } });
                    return;
                }
            }
            if (deferredAction.kind === 'pause' && pendingEvents === undefined) {
                this.scheduleTimer(state, now + this.config.reconcileIntervalMs);
                return;
            }
            if (deferredAction.kind === 'resume' && goal.phase !== 'blocked') {
                const blocker = storedRecord.blocker === undefined
                    ? undefined
                    : { ...storedRecord.blocker, revision: goal.revision };
                const record = goal.phase === 'paused'
                    ? {
                        ...storedRecord,
                        revision: goal.revision,
                        state: 'PAUSED',
                        pausedAt: storedRecord.pausedAt ?? now,
                        blocker,
                        attempt: undefined,
                        pendingGoalAction: undefined,
                        nextDueAt: undefined,
                        nextAction: undefined,
                        lastDecision: {
                            at: now,
                            code: 'owner-paused',
                            reason: 'deferred resume cancelled by a later authoritative owner pause',
                        },
                    }
                    : {
                        ...storedRecord,
                        revision: goal.revision,
                        state: blocker === undefined ? 'READY' : 'WAITING_USER',
                        blocker,
                        attempt: undefined,
                        pendingGoalAction: undefined,
                        nextDueAt: blocker === undefined ? now : undefined,
                        nextAction: undefined,
                        lastDecision: {
                            at: now,
                            code: 'owner-resumed',
                            reason: 'deferred resume completed by a later confirmed owner resume',
                        },
                    };
                await persistDeferred(record);
                this.enqueue(state, { event: { kind: 'reconcile' } });
                return;
            }
            const deferredDependency = storedRecord.blocker ?? storedRecord.outstandingDependency;
            const deferredEvents = trySessionEvents(agent);
            const deferredLimit = deferredEvents === undefined ? undefined : detectExplicitRoundLimit(deferredEvents);
            if (deferredAction.kind === 'resume' &&
                goal.phase === 'blocked' &&
                deferredLimit !== undefined &&
                goal.roundsStarted >= deferredLimit) {
                const blocker = ownerLimitBlocker(deferredLimit, goal.roundsStarted, goal.revision, now);
                await persistDeferred({
                    ...storedRecord,
                    revision: goal.revision,
                    state: 'WAITING_USER',
                    blocker,
                    outstandingDependency: undefined,
                    attempt: undefined,
                    pendingGoalAction: undefined,
                    nextDueAt: undefined,
                    nextAction: undefined,
                    lastDecision: {
                        at: now,
                        code: 'owner-limit-reached',
                        reason: 'explicit owner round limit remains binding; deferred resume cancelled',
                    },
                });
                this.enqueue(state, { event: { kind: 'reconcile' } });
                return;
            }
            if (deferredAction.kind === 'resume' &&
                deferredAction.independent !== true &&
                deferredDependency !== undefined) {
                let stillResolved = false;
                if (this.deps.resolveBlocker !== undefined) {
                    const blocker = { ...deferredDependency, revision: goal.revision };
                    const beforeOwnerSignature = ownerMessageSignature(agent);
                    try {
                        const resolution = await this.deps.resolveBlocker({
                            agent,
                            blocker,
                            event: {
                                kind: 'timer',
                                goalId: goal.id,
                                revision: goal.revision,
                                dependency: { category: blocker.category, action: blocker.action },
                            },
                        });
                        stillResolved =
                            beforeOwnerSignature !== undefined &&
                                ownerMessageSignature(agent) !== undefined &&
                                ownerMessageSignature(agent) === beforeOwnerSignature &&
                                (resolution === true || resolution === 'resolved');
                    }
                    catch {
                        stillResolved = false;
                    }
                }
                if (!stillResolved) {
                    const blocker = { ...deferredDependency, revision: goal.revision };
                    const record = {
                        ...storedRecord,
                        revision: goal.revision,
                        state: 'WAITING_USER',
                        blocker,
                        outstandingDependency: undefined,
                        attempt: undefined,
                        pendingGoalAction: undefined,
                        nextDueAt: undefined,
                        nextAction: undefined,
                        lastDecision: {
                            at: now,
                            code: 'dependency-unresolved',
                            reason: 'deferred resume rechecked the current owner dependency and it is unresolved',
                        },
                    };
                    await persistDeferred(record);
                    this.enqueue(state, { event: { kind: 'reconcile' } });
                    return;
                }
            }
            const incomingWait = pendingTriggerBound && trigger.event.kind === 'worker-event'
                ? trigger.event.technicalWaitUntil
                : undefined;
            const retried = await this.applyGoalAction(agent, goal, deferredAction, incomingWait !== undefined && incomingWait > now
                ? {
                    ...storedRecord,
                    technicalWaitUntil: Math.max(storedRecord.technicalWaitUntil ?? 0, incomingWait),
                }
                : storedRecord, deferredDependency);
            let record = retried?.record ?? storedRecord;
            if (record.technicalWaitUntil !== undefined &&
                record.technicalWaitUntil > now &&
                (record.state === 'READY' || record.state === 'RUNNING')) {
                record = {
                    ...record,
                    state: 'RETRY_WAIT',
                    attempt: undefined,
                    nextDueAt: record.technicalWaitUntil,
                    nextAction: record.nextAction ??
                        'Wait for the external technical condition to finish, then continue automatically.',
                };
            }
            await persistDeferred(record);
            if (record.pendingGoalAction === undefined) {
                this.enqueue(state, { event: { kind: 'reconcile' } });
            }
            else {
                this.scheduleTimer(state, this.nextWakeAt(record));
            }
            return;
        }
        const eventHistory = trySessionEvents(agent);
        const historyUnavailable = eventHistory === undefined;
        const events = eventHistory ?? [];
        if (historyUnavailable &&
            !(goal !== undefined &&
                goal.roundsStarted >= goal.maxGoalRounds &&
                previousRecord?.state !== 'PAUSED' &&
                previousRecord?.state !== 'WAITING_USER' &&
                previousRecord?.state !== 'COMPLETED')) {
            // Unavailable history is not an empty journal: without a ceiling decision to defer,
            // schedule a retry without deciding or launching a round.
            this.host.logger?.warn?.('goal-controller: session history unavailable; retry scheduled without launching');
            this.scheduleTimer(state, now + this.config.reconcileIntervalMs);
            return;
        }
        if (goal !== undefined && eventHistory !== undefined) {
            const goalForEvents = goalLike(goal);
            const canRecover = previousRecord === undefined ||
                (previousRecord.attempt === undefined &&
                    previousRecord.goalId === goalForEvents.id &&
                    previousRecord.revision === goalForEvents.revision &&
                    previousRecord.state !== 'PAUSED' &&
                    previousRecord.state !== 'WAITING_USER' &&
                    (previousRecord.state !== 'COMPLETED' || goalForEvents.phase === 'active'));
            if (canRecover) {
                const recovered = reconstructUnfinishedAttempt(agent, goalForEvents, now, this.config.leaseMs);
                if (recovered?.attempt !== undefined &&
                    previousRecord?.lastAttemptId !== recovered.attempt.id) {
                    if (previousRecord === undefined) {
                        previousRecord = recovered;
                    }
                    else {
                        const merged = [...(previousRecord.uncertainEffects ?? [])];
                        for (const effect of recovered.uncertainEffects ?? []) {
                            if (!merged.some((entry) => JSON.stringify(entry) === JSON.stringify(effect))) {
                                merged.push(effect);
                            }
                        }
                        previousRecord = {
                            ...previousRecord,
                            state: 'RUNNING',
                            attempt: recovered.attempt,
                            verification: undefined,
                            completedAt: undefined,
                            ...(merged.length === 0 ? {} : { uncertainEffects: merged }),
                            lastDecision: previousRecord.state === 'COMPLETED'
                                ? {
                                    at: now,
                                    code: 'contradictory-completion-recovered',
                                    reason: 'persisted completion contradicted a live admitted attempt; retained the live round',
                                }
                                : recovered.lastDecision,
                        };
                    }
                    state.record = previousRecord;
                }
                if (previousRecord === undefined) {
                    const settled = reconstructSettledRound(agent, goalForEvents, now, this.config.retryDelaysMs, this.random);
                    if (settled !== undefined) {
                        previousRecord = settled;
                        state.record = settled;
                    }
                }
            }
        }
        const ownerBlockStale = goal !== undefined &&
            eventHistory !== undefined &&
            goal.phase === 'blocked' &&
            goal.blockedReason?.code === 'owner-action-required'
            ? ownerBlockIsStale(events, goal)
            : false;
        if (goal !== undefined &&
            goal.phase === 'blocked' &&
            goal.blockedReason?.code === 'owner-action-required' &&
            !ownerBlockStale &&
            (previousRecord === undefined || previousRecord.blocker === undefined)) {
            const base = previousRecord ??
                createRecord(agent.id, goalLike(goal), now, historyUnavailable ? undefined : detectExplicitRoundLimit(events));
            const blocker = restoreOwnerBlocker(goalLike(goal), now);
            previousRecord = {
                ...base,
                revision: goal.revision,
                state: 'WAITING_USER',
                attempt: undefined,
                verification: undefined,
                blocker: { ...blocker, revision: goal.revision },
                nextDueAt: undefined,
                nextAction: undefined,
                lastDecision: {
                    at: now,
                    code: 'waiting-user',
                    reason: 'confirmed owner-only dependency restored from the Goal Service',
                },
            };
            state.record = previousRecord;
        }
        if (previousRecord === undefined &&
            goal !== undefined &&
            goal.phase === 'active' &&
            !historyUnavailable &&
            !ownerBlockStale) {
            const dependency = reconstructJournalDependency(events, goal);
            if (dependency !== undefined) {
                previousRecord = {
                    ...createRecord(agent.id, goalLike(goal), now, detectExplicitRoundLimit(events)),
                    revision: goal.revision,
                    state: 'WAITING_USER',
                    blocker: dependency,
                    nextDueAt: undefined,
                    nextAction: undefined,
                    lastDecision: {
                        at: now,
                        code: 'waiting-user',
                        reason: 'confirmed owner-only dependency reconstructed from the session journal',
                    },
                };
                state.record = previousRecord;
            }
        }
        if (previousRecord !== storedRecord)
            state.persistPending = true;
        const explicitRoundLimit = historyUnavailable ? undefined : detectExplicitRoundLimit(events);
        if (!historyUnavailable &&
            goal !== undefined &&
            explicitRoundLimit !== undefined &&
            (previousRecord === undefined ||
                previousRecord.explicitRoundLimit === undefined ||
                previousRecord.explicitRoundLimit === explicitRoundLimit)) {
            const difference = goal.maxGoalRounds - explicitRoundLimit;
            const controllerCap = difference === 1 ||
                difference === this.config.roundCeilingIncrement ||
                previousRecord?.restoreMaxGoalRounds === explicitRoundLimit ||
                (previousRecord?.pendingGoalAction?.kind === 'edit-cap' &&
                    previousRecord.pendingGoalAction.maxGoalRounds === explicitRoundLimit);
            if (controllerCap) {
                let base = previousRecord ?? createRecord(agent.id, goalLike(goal), now, explicitRoundLimit);
                base = {
                    ...base,
                    revision: goal.revision,
                    explicitRoundLimit,
                    pendingGoalAction: { kind: 'edit-cap', maxGoalRounds: explicitRoundLimit },
                    nextDueAt: now,
                };
                const retried = await this.applyGoalAction(agent, goal, { kind: 'edit-cap', maxGoalRounds: explicitRoundLimit }, base, base.blocker ?? base.outstandingDependency);
                let restored = retried?.record ?? base;
                if (restored.pendingGoalAction !== undefined) {
                    if (goal.phase === 'paused')
                        restored = { ...restored, state: 'PAUSED' };
                    state.record = restored;
                    state.persistPending = true;
                    const store = await this.ensureStore();
                    if (store !== undefined) {
                        try {
                            await store.put(restored);
                            state.persistPending = false;
                        }
                        catch { }
                    }
                    this.scheduleTimer(state, this.nextWakeAt(restored));
                    return;
                }
                if (retried?.goal !== undefined)
                    goal = retried.goal;
                if (goal.phase === 'paused') {
                    restored = {
                        ...restored,
                        state: 'PAUSED',
                        pausedAt: restored.pausedAt ?? now,
                        nextDueAt: undefined,
                        nextAction: undefined,
                        lastDecision: {
                            at: now,
                            code: 'owner-limit-restored',
                            reason: `temporary controller round cap restored to explicit owner limit ${explicitRoundLimit}`,
                        },
                    };
                }
                previousRecord = restored;
                storedRecord = restored;
                state.record = restored;
                state.persistPending = true;
            }
        }
        const recordForAdmission = previousRecord ??
            (goal === undefined
                ? undefined
                : createRecord(agent.id, goalLike(goal), now, explicitRoundLimit));
        const resumeScan = eventHistory === undefined
            ? { indexes: new Set(), confirmed: false, pending: false }
            : scanOwnerResume(events);
        let event = trigger.event;
        // A confirmed owner Stop outranks legacy blocks, admission, and other events.
        if (detectOwnerStop(events) && event.kind !== 'owner-clear') {
            event = { kind: 'owner-stop' };
        }
        if (event.kind === 'owner-resume' && resumeScan.confirmed !== true) {
            event = {
                kind: 'goal-changed',
                operation: 'resume',
                ...(event.goalId === undefined ? {} : { goalId: event.goalId }),
                ...(event.revision === undefined ? {} : { revision: event.revision }),
            };
        }
        if (goal !== undefined &&
            trigger.event.kind !== 'owner-clear' &&
            ((trigger.event.goalId !== undefined && trigger.event.goalId !== goal.id) ||
                (trigger.event.revision !== undefined && trigger.event.revision !== goal.revision) ||
                (trigger.event.attemptId !== undefined &&
                    trigger.event.attemptId !== previousRecord?.attempt?.id))) {
            const next = previousRecord === undefined ? undefined : this.nextWakeAt(previousRecord);
            this.scheduleTimer(state, next ?? now + this.config.reconcileIntervalMs);
            return;
        }
        if ((event.kind === 'timer' || event.kind === 'reconcile' || event.kind === 'startup') &&
            previousRecord?.pendingBlockerCheck !== undefined &&
            previousRecord.attempt === undefined &&
            previousRecord.pendingBlockerCheck.nextDueAt <= now &&
            goal !== undefined) {
            event = {
                kind: 'blocker-proposal',
                raw: previousRecord.pendingBlockerCheck.proposal,
                goalId: goal.id,
                revision: goal.revision,
            };
        }
        let blockerResolved;
        const dependency = previousRecord?.blocker ?? previousRecord?.outstandingDependency;
        if ((event.kind === 'owner-resume' ||
            event.kind === 'owner-message' ||
            event.kind === 'owner-input' ||
            event.kind === 'dependency-cleared' ||
            event.kind === 'timer' ||
            event.kind === 'reconcile' ||
            event.kind === 'startup') &&
            dependency !== undefined &&
            goal !== undefined &&
            !historyUnavailable &&
            !ownerBlockStale &&
            this.deps.resolveBlocker !== undefined &&
            eventBoundToCurrentDependency(event, goal, previousRecord)) {
            try {
                const authoritativeEvent = {
                    ...event,
                    goalId: goal.id,
                    revision: goal.revision,
                    dependency: { category: dependency.category, action: dependency.action },
                };
                const currentDependency = { ...dependency, revision: goal.revision };
                const beforeOwnerSignature = ownerMessageSignature(agent);
                const resolution = await this.deps.resolveBlocker({
                    agent,
                    blocker: currentDependency,
                    event: authoritativeEvent,
                });
                const afterOwnerSignature = ownerMessageSignature(agent);
                if (beforeOwnerSignature === undefined ||
                    afterOwnerSignature === undefined ||
                    afterOwnerSignature !== beforeOwnerSignature) {
                    blockerResolved = undefined;
                    this.enqueue(state, { event: { kind: 'owner-message' } });
                }
                else {
                    blockerResolved =
                        resolution === true || resolution === 'resolved'
                            ? true
                            : resolution === false || resolution === 'unresolved'
                                ? false
                                : undefined;
                }
            }
            catch {
                blockerResolved = false;
            }
        }
        let blockerCheck;
        if (event.kind === 'blocker-proposal' &&
            this.deps.blockerCheck !== undefined &&
            goal !== undefined) {
            const parsed = parseBlockerProposal(event.raw);
            if (parsed.ok) {
                try {
                    blockerCheck = await this.deps.blockerCheck({
                        agent,
                        proposal: parsed.proposal,
                        goal,
                    });
                }
                catch (error) {
                    blockerCheck = {
                        ok: false,
                        reason: `independent blocker check failed: ${String(error)}`,
                        unavailable: true,
                    };
                }
            }
        }
        const admission = recordForAdmission === undefined ? undefined : inspectAttempt(agent, recordForAdmission);
        let independentWork = event.kind === 'worker-event' ? event.independentWork : undefined;
        let independentWorkAction;
        let assessmentComplete = false;
        let syntheticWorker = false;
        const pendingList = previousRecord?.state === 'WAITING_USER' ? (previousRecord.pendingWorkerEvidence ?? []) : [];
        const readyPending = event.kind === 'worker-event'
            ? undefined
            : pendingList
                .map((entry, index) => ({ entry, index }))
                .filter(({ entry }) => (entry.retryAt ?? 0) <= now)
                .sort((left, right) => (left.entry.retryAt ?? 0) - (right.entry.retryAt ?? 0) || left.index - right.index)[0];
        const pendingEvidenceIndex = readyPending?.index;
        const pendingEvidence = event.kind === 'worker-event'
            ? {
                ...(event.detail === undefined ? {} : { detail: event.detail }),
                ...(event.evidence === undefined ? {} : { evidence: event.evidence }),
                ...(event.technicalWaitUntil === undefined
                    ? {}
                    : { technicalWaitUntil: event.technicalWaitUntil }),
            }
            : readyPending?.entry;
        if ((event.kind === 'worker-event' ||
            ((event.kind === 'timer' || event.kind === 'reconcile' || event.kind === 'startup') &&
                pendingEvidence !== undefined)) &&
            previousRecord?.state === 'WAITING_USER' &&
            previousRecord.blocker !== undefined &&
            goal !== undefined &&
            this.deps.independentWorkCheck !== undefined) {
            const assessmentEvent = event.kind === 'worker-event' ? event : { kind: 'worker-event', ...pendingEvidence };
            const beforeAssessmentOwner = ownerMessageSignature(agent);
            try {
                const assessment = await this.deps.independentWorkCheck({
                    agent,
                    goal,
                    blocker: previousRecord.blocker,
                    event: assessmentEvent,
                });
                if (assessment?.independentWork === true) {
                    independentWork = true;
                    independentWorkAction = assessment.nextAction;
                    syntheticWorker = true;
                }
                else if (assessment?.independentWork === false) {
                    independentWork = false;
                    assessmentComplete = true;
                    if (event.kind !== 'worker-event')
                        syntheticWorker = true;
                }
                else if (event.kind === 'worker-event') {
                    independentWork = undefined;
                }
                else {
                    syntheticWorker = pendingEvidence !== undefined;
                }
            }
            catch {
                if (event.kind === 'worker-event')
                    independentWork = undefined;
                else
                    syntheticWorker = pendingEvidence !== undefined;
            }
            const afterAssessmentOwner = ownerMessageSignature(agent);
            if (beforeAssessmentOwner === undefined ||
                afterAssessmentOwner === undefined ||
                afterAssessmentOwner !== beforeAssessmentOwner) {
                independentWork = undefined;
                independentWorkAction = undefined;
                assessmentComplete = false;
                syntheticWorker = false;
                blockerResolved = undefined;
                this.enqueue(state, { event: { kind: 'owner-message' } });
            }
        }
        const controllerEvent = event.kind === 'worker-event'
            ? {
                ...event,
                ...(this.deps.independentWorkCheck !== undefined
                    ? {
                        independentWork: independentWork === true ? true : independentWork === false ? false : undefined,
                    }
                    : independentWork === undefined
                        ? {}
                        : { independentWork }),
                ...(independentWorkAction === undefined ? {} : { independentWorkAction }),
                ...(assessmentComplete ? { workerAssessmentComplete: true } : {}),
            }
            : syntheticWorker
                ? {
                    kind: 'worker-event',
                    ...pendingEvidence,
                    ...(pendingEvidenceIndex === undefined ? {} : { pendingEvidenceIndex }),
                    ...(independentWork === true
                        ? {
                            independentWork: true,
                            pendingEvidenceRetry: true,
                            ...(independentWorkAction === undefined ? {} : { independentWorkAction }),
                        }
                        : assessmentComplete
                            ? {
                                independentWork: false,
                                workerAssessmentComplete: true,
                                pendingEvidenceRetry: true,
                            }
                            : { pendingEvidenceRetry: true, workerAssessmentUnavailable: true }),
                }
                : event;
        const options = {
            now,
            sessionId: agent.id,
            retryDelaysMs: this.config.retryDelaysMs,
            roundCeilingIncrement: this.config.roundCeilingIncrement,
            leaseMs: this.config.leaseMs,
            reconcileIntervalMs: this.config.reconcileIntervalMs,
            random: this.random,
            nextId: this.nextId,
            explicitRoundLimit,
            ...(historyUnavailable ? { historyUnavailable: true } : {}),
            ...(admission === undefined ? {} : { admission }),
            inboxHasMessage: inboxHasMessage(agent, recordForAdmission?.attempt?.messageId),
            agentRunning: agent.status === 'running',
            ownerResumeConfirmed: resumeScan.confirmed,
            ownerResumePending: resumeScan.pending,
            ...(ownerBlockStale ? { ownerBlockStale: true } : {}),
            ...(previousRecord !== undefined &&
                goal !== undefined &&
                objectiveEditedSinceRecord(events, goal, previousRecord)
                ? { objectiveChanged: true }
                : {}),
            ...(blockerResolved === undefined ? {} : { blockerResolved }),
            ...(blockerCheck === undefined ? {} : { blockerCheck }),
            ...(trigger.options?.technicalWaitUntil === undefined
                ? {}
                : { technicalWaitUntil: trigger.options.technicalWaitUntil }),
            ...(trigger.options?.retryAfterAt === undefined
                ? {}
                : { retryAfterAt: trigger.options.retryAfterAt }),
        };
        const decision = decide({
            ...(goal === undefined ? {} : { goal: goalLike(goal) }),
            ...(previousRecord === undefined ? {} : { previous: previousRecord }),
            event: controllerEvent,
            options,
        });
        await this.applyDecision(state, goal, previousRecord, decision, options);
    }
    async applyDecision(state, goal, previousRecord, decision, options) {
        const agent = state.agent;
        const now = options.now;
        const store = await this.ensureStore();
        if (decision.record === undefined) {
            state.record = undefined;
            state.persistPending = false;
            this.scheduleTimer(state, now + this.config.reconcileIntervalMs);
            if (previousRecord?.attempt !== undefined) {
                this.removeInboxMessage(agent, previousRecord.attempt.messageId);
                if (decision.cancelAttempt === true && agent.status === 'running')
                    this.cancelAgent(agent);
            }
            if (store !== undefined && previousRecord !== undefined) {
                try {
                    await store.delete(agent.id);
                }
                catch (error) {
                    this.host.logger?.warn?.(`goal-controller: could not clear execution record: ${String(error)}`);
                }
            }
            return;
        }
        let record = decision.record;
        const previousAttempt = previousRecord?.attempt;
        if (previousAttempt !== undefined && previousAttempt.id !== record.attempt?.id) {
            this.removeInboxMessage(agent, previousAttempt.messageId);
        }
        const cancelCause = decision.cancelAttempt === true && record.state === 'PAUSED' ? 'user' : 'technical';
        const replacedAttempt = previousAttempt !== undefined && record.attempt?.id !== previousAttempt.id;
        if (decision.cancelAttempt === true ||
            replacedAttempt ||
            (previousAttempt !== undefined && record.attempt === undefined)) {
            if (previousAttempt !== undefined)
                this.removeInboxMessage(agent, previousAttempt.messageId);
            if (agent.status === 'running' && state.record?.attempt?.status === 'admitted')
                this.cancelAgent(agent, cancelCause);
        }
        if (decision.startAttempt && record.attempt !== undefined && goal !== undefined) {
            if (store === undefined) {
                // Durable intent is required before dispatch: refuse to start without persistence.
                this.host.logger?.warn?.('goal-controller: durable record store unavailable; goal round not dispatched');
                record = {
                    ...record,
                    state: 'RETRY_WAIT',
                    attempt: undefined,
                    nextDueAt: now + this.config.reconcileIntervalMs,
                    retryCount: record.retryCount + 1,
                    lastDecision: {
                        at: now,
                        code: 'persistence-unavailable',
                        reason: 'durable record store unavailable before dispatch',
                    },
                };
                state.record = record;
                this.scheduleTimer(state, this.nextWakeAt(record));
                return;
            }
            try {
                await store.put(record);
                state.persistPending = false;
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                record = {
                    ...record,
                    state: 'RETRY_WAIT',
                    attempt: undefined,
                    nextDueAt: now + retryDelayMs(record.retryCount, this.config.retryDelaysMs, this.random),
                    retryCount: record.retryCount + 1,
                    nextAction: `Recover from persistence failure (${message}) and retry the outstanding goal work safely.`,
                    lastDecision: {
                        at: now,
                        code: 'persistence-failure',
                        reason: 'execution intent could not be persisted before dispatch',
                        detail: message,
                    },
                };
                state.record = record;
                this.scheduleTimer(state, this.nextWakeAt(record));
                return;
            }
            state.record = record;
            const message = goalMessage(record.attempt, buildRoundContext(record, goalLike(goal), previousRecord));
            try {
                const deliver = () => {
                    agent.followup(message);
                };
                if (this.host.agents.withoutInitiator !== undefined)
                    this.host.agents.withoutInitiator(deliver);
                else
                    deliver();
            }
            catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                // Queue/pre-step rejection before admission releases the claim and schedules retry.
                this.enqueue(state, {
                    event: {
                        kind: 'round-end',
                        attemptId: record.attempt.id,
                        outcome: 'queue-rejected',
                        detail,
                    },
                });
                return;
            }
            // Wait briefly for admission notification; timer/reconcile handles lost events.
            this.scheduleTimer(state, this.nextWakeAt(record));
            return;
        }
        let projectedGoal;
        if (decision.goalAction !== undefined && goal !== undefined) {
            const updated = await this.applyGoalAction(agent, goal, decision.goalAction, record, previousRecord?.blocker ?? previousRecord?.outstandingDependency);
            if (updated !== undefined) {
                record = updated.record;
                projectedGoal = updated.goal;
            }
        }
        if (store !== undefined &&
            (decision.changed || record !== previousRecord || state.persistPending === true)) {
            try {
                await store.put(record);
                state.persistPending = false;
            }
            catch (error) {
                state.persistPending = true;
                this.host.logger?.warn?.(`goal-controller: could not persist execution record: ${String(error)}`);
            }
        }
        state.record = record;
        if (record?.state === 'PAUSED' || record === undefined)
            state.pendingOwnerStop = false;
        if (projectedGoal !== undefined)
            this.enqueue(state, { event: { kind: 'reconcile' } });
        if (decision.verify === true &&
            record.verification !== undefined &&
            record.verification.result === undefined) {
            void this.runVerification(state, record.goalId, record.revision, record.verification.proposalRevision, record.verification.proposalId);
        }
        if (decision.startAttempt === false &&
            record.state === 'READY' &&
            record.attempt === undefined &&
            record.verification === undefined &&
            record.blocker === undefined &&
            decision.goalAction === undefined) {
            const due = record.nextDueAt ?? now;
            if (due <= now && goal?.phase === 'active') {
                this.scheduleTimer(state, now);
                return;
            }
        }
        this.scheduleTimer(state, this.nextWakeAt(record));
    }
    removeInboxMessage(agent, messageId) {
        try {
            const inbox = agent.inbox;
            if (inboxHasMessage(agent, messageId))
                inbox.remove?.(messageId);
        }
        catch {
            // Disposed agents fail open.
        }
    }
    cancelAgent(agent, cause = 'technical') {
        try {
            agent.cancel(cause === 'user'
                ? { kind: 'user' }
                : { kind: 'hook', reason: 'goal-controller: superseded goal execution' }, { keepInbox: true });
        }
        catch {
            // Disposed agents fail open.
        }
    }
    async applyGoalAction(agent, goal, action, record, resolvedDependency) {
        const state = this.states.get(agent.id);
        if (state === undefined)
            return undefined;
        const mutate = (operation) => {
            state.applyingGoalMutation += 1;
            try {
                return operation();
            }
            finally {
                state.applyingGoalMutation -= 1;
            }
        };
        let pauseRestore;
        const failedRecord = (reason) => ({
            ...record,
            state: 'READY',
            nextDueAt: this.now(),
            nextAction: `Completion projection deferred: ${reason}`,
            lastDecision: { at: this.now(), code: 'completion-deferred', reason },
        });
        try {
            let updated;
            if (action.kind === 'pause') {
                pauseRestore = record.restoreMaxGoalRounds ?? goal.maxGoalRounds;
                if (goal.phase === 'active') {
                    updated = mutate(() => this.host.goals.pause(agent, goalRef(goal)));
                    if (updated.maxGoalRounds !== pauseRestore) {
                        updated = mutate(() => this.host.goals.edit(agent, goalRef(updated), {
                            maxGoalRounds: pauseRestore,
                        }));
                    }
                    if (agent.status === 'running')
                        this.cancelAgent(agent, 'user');
                }
                else if (goal.phase === 'blocked') {
                    try {
                        updated = mutate(() => this.host.goals.pause(agent, goalRef(goal)));
                    }
                    catch {
                        let target = goal;
                        if (target.roundsStarted >= target.maxGoalRounds) {
                            const temporaryCap = target.roundsStarted + 1;
                            target = mutate(() => this.host.goals.edit(agent, goalRef(target), { maxGoalRounds: temporaryCap }));
                        }
                        const active = mutate(() => this.host.goals.resume(agent, goalRef(target)));
                        updated = mutate(() => this.host.goals.pause(agent, goalRef(active)));
                    }
                    if (updated.maxGoalRounds !== pauseRestore) {
                        updated = mutate(() => this.host.goals.edit(agent, goalRef(updated), {
                            maxGoalRounds: pauseRestore,
                        }));
                    }
                    if (agent.status === 'running')
                        this.cancelAgent(agent, 'user');
                }
                else if (goal.phase === 'paused') {
                    updated = goal;
                    if (goal.maxGoalRounds !== pauseRestore) {
                        updated = mutate(() => this.host.goals.edit(agent, goalRef(goal), { maxGoalRounds: pauseRestore }));
                    }
                }
            }
            else if (action.kind === 'block') {
                if (goal.phase === 'active') {
                    updated = mutate(() => this.host.goals.block(agent, goalRef(goal), {
                        code: action.code,
                        message: action.message,
                    }));
                }
            }
            else if (action.kind === 'complete') {
                if (goal.phase !== 'complete') {
                    if (this.deps.completionGuard !== undefined) {
                        const refusal = await this.deps.completionGuard({ agent, goal, record });
                        if (refusal !== undefined) {
                            return {
                                record: {
                                    ...record,
                                    state: 'READY',
                                    nextDueAt: this.now(),
                                    nextAction: `Completion refused: ${refusal}`,
                                    lastDecision: {
                                        at: this.now(),
                                        code: 'completion-refused',
                                        reason: refusal,
                                    },
                                },
                            };
                        }
                    }
                    if (state.pendingOwnerStop === true) {
                        this.enqueue(state, { event: { kind: 'owner-stop' } });
                        return {
                            record: failedRecord('the owner stopped the goal during completion verification'),
                        };
                    }
                    const latest = this.readGoal(agent);
                    if (latest === undefined || latest.id !== goal.id || latest.revision !== goal.revision) {
                        this.enqueue(state, { event: { kind: 'reconcile' } });
                        return {
                            record: failedRecord('the goal changed while completion was being verified'),
                            ...(latest === undefined ? {} : { goal: latest }),
                        };
                    }
                    updated = mutate(() => this.host.goals.complete(agent, goalRef(goal)));
                }
            }
            else if (action.kind === 'resume') {
                if (goal.phase === 'blocked' || goal.phase === 'paused') {
                    let target = goal;
                    if (target.phase === 'blocked' &&
                        target.roundsStarted >= target.maxGoalRounds &&
                        record.explicitRoundLimit === undefined) {
                        target = mutate(() => this.host.goals.edit(agent, goalRef(target), {
                            maxGoalRounds: target.maxGoalRounds + this.config.roundCeilingIncrement,
                        }));
                    }
                    updated = mutate(() => this.host.goals.resume(agent, goalRef(target)));
                }
            }
            else if (action.kind === 'edit-cap') {
                if (goal.roundsStarted >= goal.maxGoalRounds ||
                    action.maxGoalRounds !== goal.maxGoalRounds) {
                    updated = mutate(() => this.host.goals.edit(agent, goalRef(goal), {
                        maxGoalRounds: action.maxGoalRounds,
                    }));
                }
                else {
                    updated = goal;
                }
                if (updated.phase === 'blocked' && updated.roundsStarted < updated.maxGoalRounds) {
                    updated = mutate(() => this.host.goals.resume(agent, goalRef(updated)));
                }
            }
            if (updated === undefined)
                return { record };
            const revision = updated.revision;
            let next = {
                ...record,
                revision,
                blocker: record.blocker === undefined ? undefined : { ...record.blocker, revision },
                outstandingDependency: record.outstandingDependency === undefined
                    ? undefined
                    : { ...record.outstandingDependency, revision },
                pendingGoalAction: undefined,
                restoreMaxGoalRounds: undefined,
            };
            if (action.kind === 'pause') {
                next = {
                    ...next,
                    state: 'PAUSED',
                    attempt: undefined,
                    nextDueAt: undefined,
                    nextAction: undefined,
                    pausedAt: record.pausedAt ?? updated.updatedAt,
                };
            }
            else if (action.kind === 'block') {
                next = {
                    ...next,
                    state: 'WAITING_USER',
                    attempt: undefined,
                    ...(record.attempt === undefined ? {} : { lastAttemptId: record.attempt.id }),
                    nextDueAt: undefined,
                    nextAction: undefined,
                };
            }
            else if (action.kind === 'complete') {
                next = {
                    ...next,
                    state: 'COMPLETED',
                    attempt: undefined,
                    nextDueAt: undefined,
                    nextAction: undefined,
                    completedAt: record.completedAt ?? updated.updatedAt,
                };
            }
            else if (action.kind === 'resume' || action.kind === 'edit-cap') {
                next = {
                    ...next,
                    state: 'READY',
                    attempt: undefined,
                    nextDueAt: this.now(),
                    blocker: undefined,
                    nextAction: record.nextAction ??
                        (action.kind === 'edit-cap'
                            ? undefined
                            : 'Continue eligible work toward the current objective.'),
                    lastDecision: action.kind === 'edit-cap'
                        ? {
                            at: this.now(),
                            code: 'round-ceiling-raised',
                            reason: `technical round ceiling raised from ${goal.maxGoalRounds} to ${updated.maxGoalRounds}; existing next action preserved`,
                        }
                        : record.lastDecision,
                };
            }
            return { record: next, goal: updated };
        }
        catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            this.host.logger?.warn?.(`goal-controller: goal action ${action.kind} failed: ${String(error)}`);
            if (action.kind === 'edit-cap' || action.kind === 'resume' || action.kind === 'pause') {
                const retryCount = record.retryCount + 1;
                const delay = retryDelayMs(record.retryCount, this.config.retryDelaysMs, this.random);
                const pendingGoalAction = action.kind === 'pause'
                    ? { kind: 'pause' }
                    : action.kind === 'resume'
                        ? {
                            kind: 'resume',
                            ...(record.outstandingDependency === undefined ? {} : { independent: true }),
                        }
                        : action;
                const restoreMaxGoalRounds = action.kind === 'pause'
                    ? (pauseRestore ?? record.restoreMaxGoalRounds ?? goal.maxGoalRounds)
                    : record.restoreMaxGoalRounds;
                return {
                    record: {
                        ...record,
                        ...(action.kind === 'pause'
                            ? {
                                state: 'PAUSED',
                                pausedAt: record.pausedAt ?? this.now(),
                                nextAction: undefined,
                                blocker: record.blocker,
                            }
                            : { state: 'RETRY_WAIT' }),
                        ...(action.kind === 'resume' &&
                            record.blocker === undefined &&
                            record.outstandingDependency === undefined &&
                            resolvedDependency !== undefined
                            ? { blocker: { ...resolvedDependency, revision: record.revision } }
                            : {}),
                        nextDueAt: this.now() + delay,
                        retryCount,
                        pendingGoalAction,
                        ...(restoreMaxGoalRounds === undefined ? {} : { restoreMaxGoalRounds }),
                        ...(action.kind === 'pause'
                            ? {}
                            : {
                                nextAction: record.nextAction ??
                                    'Complete the deferred goal projection within existing authority and continue the accepted objective.',
                            }),
                        lastDecision: {
                            at: this.now(),
                            code: 'technical-retry',
                            reason: `goal action ${action.kind} failed; automatic retry scheduled`,
                            detail,
                        },
                    },
                };
            }
            // Stale revision or rejected transition: re-evaluate from authoritative goal state.
            return { record: action.kind === 'complete' ? failedRecord(detail) : record };
        }
    }
    async runVerification(state, goalId, revision, proposalRevision, proposalId) {
        const key = `${goalId}:${revision}:${proposalId ?? proposalRevision}`;
        if (this.verifyingProposals.has(key))
            return;
        this.verifyingProposals.add(key);
        const agent = state.agent;
        try {
            const goal = this.readGoal(agent);
            const record = state.record;
            if (goal === undefined ||
                record === undefined ||
                goal.id !== goalId ||
                record.revision !== revision ||
                record.goalId !== goalId ||
                record.verification === undefined ||
                record.verification.proposalRevision !== proposalRevision ||
                (proposalId !== undefined && record.verification.proposalId !== proposalId))
                return;
            const proposal = {
                source: record.verification.source,
                evidence: record.verification.evidence,
                revision: record.verification.proposalRevision,
                proposedAt: record.verification.requestedAt,
            };
            let result;
            try {
                const external = this.deps.externalVerifier?.();
                const verifier = external?.verify?.bind(external) ?? this.deps.verify;
                const injectedTestVerifier = this.deps.verify !== undefined && verifier === this.deps.verify;
                result =
                    verifier !== undefined
                        ? await this.withVerificationTimeout(Promise.resolve(verifier({
                            goal,
                            record,
                            criteria: record.criteria,
                            evidence: proposal.evidence,
                            source: proposal.source,
                        })))
                        : await verifyMechanicalEvidence({
                            workspace: agent.session.header?.cwd ??
                                process.cwd(),
                            goal: goalLike(goal),
                            criteria: record.criteria,
                            evidence: proposal.evidence,
                        });
                result = normalizeVerificationResult(result) ?? {
                    verified: false,
                    malformed: true,
                    missing: ['malformed verification output'],
                };
                if (result.verified === true && !injectedTestVerifier) {
                    const rechecked = await verifyMechanicalEvidence({
                        workspace: agent.session.header?.cwd ??
                            process.cwd(),
                        goal: goalLike(goal),
                        criteria: record.criteria,
                        evidence: proposal.evidence,
                    });
                    if (rechecked.verified !== true && (rechecked.mechanicalGaps?.length ?? 0) > 0) {
                        result = {
                            verified: false,
                            missing: rechecked.mechanicalGaps,
                            mechanicalGaps: rechecked.mechanicalGaps,
                        };
                    }
                    else if (rechecked.malformed === true || rechecked.unavailable === true) {
                        result = rechecked;
                    }
                }
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                const unavailable = /quota|unavailable|timeout|exhaust|rate.?limit/i.test(message);
                result = unavailable
                    ? { verified: false, unavailable: true, missing: [`verifier unavailable: ${message}`] }
                    : { verified: false, malformed: true, missing: [`verification failed: ${message}`] };
            }
            const current = state.record;
            if (current === undefined ||
                current.goalId !== goalId ||
                current.revision !== revision ||
                current.verification?.proposalRevision !== proposalRevision ||
                (proposalId !== undefined && current.verification?.proposalId !== proposalId))
                return;
            this.enqueue(state, {
                event: {
                    kind: 'verification-result',
                    goalId,
                    revision,
                    ...(proposalId === undefined ? {} : { proposalId }),
                    proposalRevision,
                    result,
                },
            });
        }
        finally {
            this.verifyingProposals.delete(key);
        }
    }
    async withVerificationTimeout(verification) {
        let timer;
        try {
            return await Promise.race([
                verification,
                new Promise((resolve) => {
                    timer = setTimeout(() => {
                        resolve({
                            verified: false,
                            unavailable: true,
                            missing: ['verifier timeout'],
                        });
                    }, this.config.verificationTimeoutMs);
                }),
            ]);
        }
        finally {
            if (timer !== undefined)
                clearTimeout(timer);
        }
    }
    /** Handle `agent/pre-step` for goal-round admission fencing. */
    async preStep(payload, next) {
        const agent = payload.agent;
        if (this.states.get(agent.id)?.pendingOwnerStop === true)
            return { kind: 'reject' };
        const pausedState = this.states.get(agent.id);
        if (pausedState?.record?.state === 'PAUSED') {
            const synthetic = payload.messages.find((message) => {
                const kind = message.source?.kind;
                return typeof kind === 'string' && kind !== 'user';
            });
            if (synthetic !== undefined)
                return { kind: 'reject' };
        }
        const submitted = payload.messages.find((message) => {
            const source = message.source;
            return source.kind === 'goal';
        });
        if (submitted === undefined) {
            const settlement = payload.messages.find((message) => {
                const source = message.source;
                return source.kind === 'subagent-settled';
            });
            if (settlement === undefined)
                return next();
            const state = this.states.get(agent.id);
            const goal = this.readGoal(agent);
            if (state === undefined || goal === undefined)
                return next();
            const record = state.record;
            if (record?.state === 'PAUSED' ||
                record?.state === 'COMPLETED' ||
                goal.phase === 'paused' ||
                goal.phase === 'complete') {
                return next();
            }
            if (state.turnHasGoalRound && record?.attempt?.status === 'admitted')
                return next();
            const notice = subagentSettlementMessage(settlement);
            this.enqueue(state, {
                event: {
                    kind: 'worker-event',
                    detail: notice.detail,
                    ...(notice.evidence.length === 0 ? {} : { evidence: notice.evidence }),
                },
            });
            return { kind: 'reject' };
        }
        const state = this.states.get(agent.id);
        const events = trySessionEvents(agent);
        if (events === undefined) {
            if (state !== undefined)
                this.enqueue(state, { event: { kind: 'reconcile' } });
            return { kind: 'reject' };
        }
        if (detectOwnerStop(events)) {
            if (state !== undefined) {
                state.pendingOwnerStop = true;
                this.enqueue(state, { event: { kind: 'owner-stop' } });
            }
            return { kind: 'reject' };
        }
        const record = state?.record;
        const goal = this.readGoal(agent);
        const source = submitted.source;
        const attempt = record?.attempt;
        const valid = state !== undefined &&
            record !== undefined &&
            goal !== undefined &&
            attempt !== undefined &&
            attempt.status === 'queued' &&
            attempt.messageId === String(submitted.id) &&
            attempt.goalId === source.goalId &&
            attempt.revision === source.revision &&
            attempt.round === source.round &&
            goal.id === source.goalId &&
            goal.revision === source.revision &&
            goal.phase === 'active' &&
            source.round === goal.roundsStarted + 1 &&
            record.state === 'RUNNING' &&
            record.blocker === undefined;
        if (!valid) {
            if (state !== undefined)
                this.enqueue(state, { event: { kind: 'reconcile' } });
            return { kind: 'reject' };
        }
        const admissionHistory = trySessionEvents(agent);
        if (admissionHistory === undefined) {
            if (state !== undefined)
                this.enqueue(state, { event: { kind: 'reconcile' } });
            return { kind: 'reject' };
        }
        const activeLimit = detectExplicitRoundLimit(admissionHistory) ?? record?.explicitRoundLimit;
        if (activeLimit !== undefined && source.round > activeLimit) {
            if (state !== undefined)
                this.enqueue(state, { event: { kind: 'reconcile' } });
            return { kind: 'reject' };
        }
        let decision;
        try {
            decision = await next();
        }
        catch (error) {
            if (state !== undefined && attempt !== undefined) {
                this.enqueue(state, {
                    event: {
                        kind: 'round-end',
                        attemptId: attempt.id,
                        outcome: 'prompt-rejected',
                        detail: 'pre-step threw',
                    },
                });
            }
            throw error;
        }
        if (decision.kind === 'reject') {
            if (state !== undefined && attempt !== undefined) {
                this.enqueue(state, {
                    event: {
                        kind: 'round-end',
                        attemptId: attempt.id,
                        outcome: 'prompt-rejected',
                        detail: 'pre-step rejected the goal round',
                    },
                });
            }
            return decision;
        }
        if (state?.pendingOwnerStop === true) {
            this.enqueue(state, { event: { kind: 'owner-stop' } });
            return { kind: 'reject' };
        }
        const currentGoal = this.readGoal(agent);
        const currentRecord = state?.record;
        const currentAttempt = currentRecord?.attempt;
        const currentHistory = trySessionEvents(agent);
        const currentLimit = currentHistory === undefined
            ? undefined
            : (detectExplicitRoundLimit(currentHistory) ?? currentRecord?.explicitRoundLimit);
        const limitAllowsAdmission = currentHistory !== undefined && (currentLimit === undefined || source.round <= currentLimit);
        const stillAuthorized = state !== undefined &&
            !state.disposed &&
            limitAllowsAdmission &&
            currentRecord !== undefined &&
            currentGoal !== undefined &&
            currentAttempt !== undefined &&
            currentAttempt.id === attempt.id &&
            currentAttempt.status === 'queued' &&
            currentRecord.state === 'RUNNING' &&
            currentRecord.blocker === undefined &&
            currentGoal.id === source.goalId &&
            currentGoal.revision === source.revision &&
            currentGoal.phase === 'active';
        if (!stillAuthorized) {
            if (state !== undefined)
                this.enqueue(state, { event: { kind: 'reconcile' } });
            return { kind: 'reject' };
        }
        return { ...decision, startsRequestSeries: true };
    }
    /** Mediate model-originated terminal goal transitions before the tool body runs. */
    async preTool(exec, next) {
        if (exec.agent === undefined || isSubagent(exec.agent))
            return next();
        const guardState = this.states.get(exec.agent.id);
        if (guardState !== undefined) {
            await this.ensureRecord(guardState);
            let record = guardState.record;
            if (record === undefined || record.attempt === undefined) {
                const goal = this.readGoal(exec.agent);
                if (goal !== undefined) {
                    const recovered = reconstructUnfinishedAttempt(exec.agent, goalLike(goal), this.now(), this.config.leaseMs);
                    if (recovered?.attempt !== undefined && record?.lastAttemptId !== recovered.attempt.id) {
                        if (record === undefined) {
                            record = recovered;
                            guardState.record = record;
                            guardState.persistPending = true;
                        }
                        else {
                            const merged = [...(record.uncertainEffects ?? [])];
                            for (const effect of recovered.uncertainEffects ?? []) {
                                if (!merged.some((entry) => JSON.stringify(entry) === JSON.stringify(effect))) {
                                    merged.push(effect);
                                }
                            }
                            if (merged.length > 0) {
                                record = { ...record, uncertainEffects: merged };
                                guardState.record = record;
                                guardState.persistPending = true;
                            }
                        }
                    }
                }
            }
            if (record === undefined) {
                const goal = this.readGoal(exec.agent);
                if (goal !== undefined) {
                    const settled = reconstructSettledRound(exec.agent, goalLike(goal), this.now(), this.config.retryDelaysMs, this.random);
                    if (settled !== undefined) {
                        record = settled;
                        guardState.record = settled;
                        guardState.persistPending = true;
                    }
                }
            }
            let uncertain = record?.uncertainEffects;
            if (uncertain !== undefined && uncertain.length > 0 && record?.attempt !== undefined) {
                const events = trySessionEvents(exec.agent);
                const messageIndex = events === undefined ? -1 : findGoalMessageIndex(events, record.attempt);
                if (events !== undefined && messageIndex >= 0) {
                    const verified = analyzeRound(exec.agent, messageIndex, events).verifiedResources;
                    if (verified.length > 0) {
                        const verifiedSet = new Set(verified.map(normalizeEffectResource));
                        uncertain = uncertain.filter((raw) => {
                            const effect = normalizeStoredEffect(raw);
                            return effect?.resource === undefined || !verifiedSet.has(effect.resource);
                        });
                    }
                }
            }
            if (uncertain !== undefined && uncertain.length > 0 && !SAFE_REPLAY_TOOLS.has(exec.name)) {
                const candidate = toolOperation(exec.name, exec.arguments);
                const repeated = uncertain.some((raw) => {
                    const effect = normalizeStoredEffect(raw);
                    return effect !== undefined && effectMayRepeat(effect, candidate);
                });
                if (repeated) {
                    return {
                        kind: 'deny',
                        reason: `Goal Controller: this ${exec.name}${candidate.resource === undefined ? '' : ` (${candidate.resource})`} call may repeat an uncertain external effect from an interrupted attempt. Inspect actual artifacts and results for that operation first, then use a different safe action or an independent resource instead of blindly repeating it.`,
                    };
                }
            }
        }
        if (exec.name !== 'update_goal')
            return next();
        const args = argsObject(exec.arguments);
        if (args === undefined)
            return next();
        const action = args.action;
        if (action === 'resume') {
            return {
                kind: 'deny',
                reason: 'Only an explicit owner /goal resume command can resume a paused goal; model goal updates cannot clear owner control.',
            };
        }
        if (action === 'edit' &&
            (args.max_goal_rounds !== undefined || args.maxGoalRounds !== undefined)) {
            return {
                kind: 'deny',
                reason: 'Round limits are owner-controlled; the model cannot change max_goal_rounds. Ask the owner to change the limit with the goal command.',
            };
        }
        if (action !== 'complete' && action !== 'blocked')
            return next();
        const agent = exec.agent;
        const state = this.states.get(agent.id);
        if (state === undefined)
            return next();
        await this.ensureRecord(state);
        const goal = this.readGoal(agent);
        if (goal === undefined) {
            return { kind: 'deny', reason: 'No current goal exists; the goal update was not applied.' };
        }
        const goalId = args.goal_id;
        const revision = args.revision;
        if (goalId !== goal.id || revision !== goal.revision) {
            return {
                kind: 'deny',
                reason: `Stale goal reference; current goal is ${goal.id} revision ${goal.revision}. Refresh with get_goal and submit again.`,
            };
        }
        if (action === 'complete') {
            await this.enqueueWait(state, {
                kind: 'completion-proposal',
                source: 'model',
                evidence: [],
                goalId: goal.id,
                revision: goal.revision,
            });
            return {
                kind: 'deny',
                reason: 'Completion is a proposal for Goal Controller verification; it was not committed. Current evidence must satisfy every accepted criterion.',
            };
        }
        const raw = args.blocked_reason;
        await this.enqueueWait(state, {
            kind: 'blocker-proposal',
            raw,
            goalId: goal.id,
            revision: goal.revision,
        });
        const record = state.record;
        if (record?.state === 'WAITING_USER' &&
            record.blocker !== undefined &&
            record.lastDecision.code === 'waiting-user') {
            return {
                kind: 'deny',
                reason: `Blocker proposal accepted: owner action required (${record.blocker.category}): ${record.blocker.action}. No model rounds run while waiting.`,
            };
        }
        const nextAction = record?.nextAction ?? 'Continue diagnosis and authorized work.';
        return { kind: 'deny', reason: `Blocker proposal rejected: ${nextAction}` };
    }
    /** Route successful work checkpoint `done` proposals to verification; never let it decide completion. */
    onToolResult(exec, result) {
        if (exec.agent === undefined)
            return;
        const state = this.states.get(exec.agent.id);
        if (state === undefined)
            return;
        if (!result.isError && SAFE_REPLAY_TOOLS.has(exec.name)) {
            const operation = toolOperation(exec.name, exec.arguments);
            if (operation.resource !== undefined) {
                const goal = this.readGoal(exec.agent);
                const uncertain = state.record?.uncertainEffects;
                if (goal !== undefined &&
                    uncertain?.some((raw) => {
                        const effect = normalizeStoredEffect(raw);
                        return effect?.resource === operation.resource;
                    }) === true) {
                    this.enqueue(state, {
                        event: {
                            kind: 'effect-verified',
                            goalId: goal.id,
                            revision: goal.revision,
                            resource: operation.resource,
                            tool: exec.name,
                        },
                    });
                }
            }
        }
        if (exec.name !== 'work_checkpoint' || result.isError)
            return;
        const args = argsObject(exec.arguments);
        if (args?.outcome !== 'done')
            return;
        const goal = this.readGoal(exec.agent);
        if (goal === undefined || goal.phase !== 'active')
            return;
        const attempt = state.record?.attempt;
        if (attempt === undefined ||
            attempt.status !== 'admitted' ||
            attempt.goalId !== goal.id ||
            attempt.revision !== goal.revision) {
            return;
        }
        const verified = Array.isArray(args.verified)
            ? args.verified.filter((value) => typeof value === 'string')
            : [];
        const evidence = verified.map((text) => ({
            criterion: goal.objective,
            evidence: text,
            kind: 'checkpoint',
            current: true,
            revision: goal.revision,
        }));
        this.enqueue(state, {
            event: {
                kind: 'completion-proposal',
                source: 'checkpoint',
                evidence,
                goalId: goal.id,
                revision: goal.revision,
            },
        });
    }
    /** Observe one session event and route work-relevant transitions to serialized evaluation. */
    onSessionEvent(session, event) {
        const state = [...this.states.values()].find((candidate) => candidate.agent.session.id === session.id && !candidate.disposed);
        if (state === undefined)
            return;
        if (event.type === 'turn/start') {
            state.currentTurn = event.data.turn;
            state.turnHasGoalRound = false;
            return;
        }
        if (event.type === 'user/message') {
            const source = event.data.source;
            if (source.kind === 'goal') {
                state.turnHasGoalRound = true;
                const attempt = state.record?.attempt;
                if (attempt !== undefined &&
                    String(event.data.id) === attempt.messageId &&
                    attempt.goalId === source.goalId &&
                    attempt.revision === source.revision &&
                    attempt.round === source.round) {
                    this.enqueue(state, {
                        event: {
                            kind: 'attempt-admitted',
                            attemptId: attempt.id,
                            ...(state.currentTurn === undefined ? {} : { turn: state.currentTurn }),
                        },
                    });
                }
            }
            else if (state.record?.state === 'WAITING_USER') {
                this.enqueue(state, { event: { kind: 'owner-message' } });
            }
            return;
        }
        if (event.type === 'tool/result') {
            const message = event.data.message;
            if (message.isError === true || typeof message.toolCallId !== 'string')
                return;
            const events = trySessionEvents(state.agent);
            if (events === undefined)
                return;
            let callName;
            let callArguments;
            for (let index = events.length - 1; index >= 0; index -= 1) {
                const candidate = events[index];
                if (candidate?.type !== 'tool/call')
                    continue;
                const data = candidate.data;
                if (data.callId !== message.toolCallId)
                    continue;
                if (typeof data.name === 'string')
                    callName = data.name;
                callArguments = data.arguments;
                break;
            }
            if (callName === undefined || !SAFE_REPLAY_TOOLS.has(callName))
                return;
            const operation = toolOperation(callName, callArguments);
            if (operation.resource === undefined)
                return;
            const goal = this.readGoal(state.agent);
            const uncertain = state.record?.uncertainEffects;
            if (goal !== undefined &&
                uncertain?.some((raw) => {
                    const effect = normalizeStoredEffect(raw);
                    return effect?.resource === operation.resource;
                }) === true) {
                this.enqueue(state, {
                    event: {
                        kind: 'effect-verified',
                        goalId: goal.id,
                        revision: goal.revision,
                        resource: operation.resource,
                        tool: callName,
                    },
                });
            }
            return;
        }
        if (event.type === 'turn/end') {
            const reason = event.data.reason;
            const classified = classifyTurnEnd(reason);
            const attempt = state.record?.attempt;
            const turn = event.data.turn;
            state.turnHasGoalRound = false;
            if (classified.outcome === 'aborted-user') {
                const goal = this.readGoal(state.agent);
                if (goal !== undefined &&
                    goal.phase !== 'complete' &&
                    state.record?.state !== 'PAUSED' &&
                    state.record?.state !== 'COMPLETED') {
                    state.pendingOwnerStop = true;
                    this.enqueue(state, { event: { kind: 'owner-stop' } });
                    return;
                }
            }
            if (attempt !== undefined &&
                attempt.status === 'admitted' &&
                (attempt.turn === undefined || attempt.turn === turn)) {
                const events = trySessionEvents(state.agent);
                const messageIndex = events === undefined ? -1 : findGoalMessageIndex(events, attempt);
                const diagnostics = events === undefined || messageIndex < 0
                    ? { progress: ['tool calls: 0; tool errors: 0'], verifiedResources: [] }
                    : analyzeRound(state.agent, messageIndex, events);
                const evidence = [...diagnostics.progress];
                const effects = events === undefined || messageIndex < 0
                    ? []
                    : inspectUncertainEffects(state.agent, messageIndex, events, {
                        includeSuccessful: classified.outcome !== 'completed',
                    });
                const retryCandidate = classified.retryAfterMs !== undefined && classified.retryAfterMs > 0
                    ? this.now() + classified.retryAfterMs
                    : undefined;
                const retryAfterAt = retryCandidate !== undefined && safeStatusTime(retryCandidate) !== undefined
                    ? retryCandidate
                    : undefined;
                this.enqueue(state, {
                    event: {
                        kind: 'round-end',
                        attemptId: attempt.id,
                        outcome: classified.outcome,
                        ...(classified.detail === undefined ? {} : { detail: classified.detail }),
                        evidence,
                        ...(effects.length === 0 ? {} : { effects }),
                        ...(diagnostics.verifiedResources.length === 0
                            ? {}
                            : { verifiedResources: diagnostics.verifiedResources }),
                        ...(diagnostics.failedApproach === undefined
                            ? {}
                            : { failedApproach: diagnostics.failedApproach }),
                        ...(diagnostics.failureDetail === undefined
                            ? {}
                            : { failureDetail: diagnostics.failureDetail }),
                        ...(retryAfterAt === undefined ? {} : { retryAfterAt }),
                    },
                });
                return;
            }
            return;
        }
        if (event.type === 'command/done') {
            const commandId = event.data.commandId;
            const history = trySessionEvents(state.agent);
            if (history !== undefined &&
                isOwnerResumeCommand(history, typeof commandId === 'string' ? commandId : undefined)) {
                this.enqueue(state, { event: { kind: 'reconcile' } });
            }
            return;
        }
        if (event.type === 'goal/change') {
            if (state.applyingGoalMutation > 0)
                return;
            const data = event.data;
            const ref = data.ref ??
                (data.goal === undefined
                    ? undefined
                    : { id: data.goal.id, revision: data.goal.revision });
            this.enqueue(state, {
                event: touchGoalChange(state, {
                    ...(data.operation === undefined ? {} : { operation: data.operation }),
                    ...(ref === undefined ? {} : { ref }),
                    ...(data.goal === undefined ? {} : { goal: data.goal }),
                }),
            });
        }
    }
    /** Keep parent settlement notices from bypassing a managed goal's serialized controller. */
    onInboxInserted(agent, message) {
        if (this.stopped || !this.config.enabled)
            return;
        const state = this.states.get(agent.id);
        if (state === undefined || state.disposed)
            return;
        const source = message.source;
        if (source.kind !== 'subagent-settled')
            return;
        const goal = this.readGoal(agent);
        if (goal === undefined)
            return;
        const currentRecord = state.record;
        if (currentRecord?.state === 'PAUSED' ||
            currentRecord?.state === 'COMPLETED' ||
            goal.phase === 'paused' ||
            goal.phase === 'complete') {
            return;
        }
        try {
            const inbox = agent.inbox;
            const id = String(message.id);
            const inNextStep = inbox.nextStep?.some((entry) => String(entry.id) === id) === true;
            if (inNextStep)
                return;
            const inNextTurn = inbox.nextTurn?.some((entry) => String(entry.id) === id) === true;
            if (!inNextTurn)
                return;
            inbox.remove?.(message.id);
        }
        catch {
            return;
        }
        const notice = subagentSettlementMessage(message);
        this.enqueue(state, {
            event: {
                kind: 'worker-event',
                detail: notice.detail,
                ...(notice.evidence.length === 0 ? {} : { evidence: notice.evidence }),
            },
        });
    }
    onGoalChanged(agent, change) {
        const state = this.states.get(agent.id);
        if (state === undefined || state.applyingGoalMutation > 0)
            return;
        this.enqueue(state, { event: touchGoalChange(state, change) });
    }
    onAgentStatus(agent, status) {
        if (status !== 'idle')
            return;
        const state = this.states.get(agent.id);
        if (state === undefined)
            return;
        this.enqueue(state, { event: { kind: 'reconcile' } });
    }
    onAgentError(agent) {
        const state = this.states.get(agent.id);
        if (state === undefined)
            return;
        this.enqueue(state, { event: { kind: 'reconcile' } });
    }
    /** Public service notify path for Workflows, workers, Loop Guard, and checkpoints. */
    notify(sessionId, event) {
        const state = this.states.get(sessionId);
        if (state === undefined)
            return Promise.resolve();
        if (!notificationKind(event.kind))
            return Promise.resolve();
        const binding = {
            ...(event.goalId === undefined ? {} : { goalId: event.goalId }),
            ...(event.revision === undefined ? {} : { revision: event.revision }),
            ...(event.attemptId === undefined ? {} : { attemptId: event.attemptId }),
            ...(event.independentWork === undefined ? {} : { independentWork: event.independentWork }),
            ...(event.dependency === undefined ? {} : { dependency: event.dependency }),
        };
        if (event.kind === 'dependency-cleared') {
            return this.enqueueWait(state, {
                kind: 'dependency-cleared',
                ...binding,
                ...(event.evidence === undefined ? {} : { evidence: event.evidence }),
                ...(event.blockerResolved === undefined ? {} : { blockerResolved: event.blockerResolved }),
            });
        }
        if (event.kind === 'owner-input' || event.kind === 'owner-message') {
            return this.enqueueWait(state, {
                kind: event.kind,
                ...binding,
                ...(event.evidence === undefined ? {} : { evidence: event.evidence }),
                ...(event.blockerResolved === undefined ? {} : { blockerResolved: event.blockerResolved }),
            });
        }
        return this.enqueueWait(state, {
            kind: event.kind,
            ...binding,
            ...(event.detail === undefined ? {} : { detail: event.detail }),
            ...(event.evidence === undefined ? {} : { evidence: event.evidence }),
            ...(event.technicalWaitUntil === undefined
                ? {}
                : { technicalWaitUntil: event.technicalWaitUntil }),
        });
    }
    status(sessionId) {
        const live = this.states.get(sessionId);
        if (live !== undefined)
            return projectStatus(live.record);
        try {
            return projectStatus(this.store?.get(sessionId));
        }
        catch {
            return projectStatus(undefined);
        }
    }
    record(sessionId) {
        return this.states.get(sessionId)?.record;
    }
    async submitCompletionProposal(agent, evidence) {
        const state = this.states.get(agent.id);
        if (state === undefined)
            return;
        const goal = this.readGoal(agent);
        if (goal === undefined)
            return;
        await this.enqueueWait(state, {
            kind: 'completion-proposal',
            source: 'model',
            evidence,
            goalId: goal.id,
            revision: goal.revision,
        });
    }
    /** Cold-session discovery and automatic restoration for Hosts exposing the Session controller. */
    async discoverUnfinishedSessions(services) {
        if (this.stopped || !this.config.enabled)
            return 0;
        this.discoveryServices = services;
        if (this.discoveryInFlight || this.discoveryComplete)
            return 0;
        const controller = services.sessionController;
        if (controller === undefined)
            return 0;
        this.discoveryInFlight = true;
        let resumed = 0;
        let failed = false;
        const abort = new AbortController();
        try {
            const listed = await controller.list({}, abort.signal);
            for (const item of listed.items) {
                if (this.stopped)
                    break;
                if (item.running ||
                    item.agentAvailable ||
                    item.origin === 'subagent' ||
                    item.origin === 'side' ||
                    item.cwd === undefined)
                    continue;
                if (this.host.agents.get(item.sessionId) !== undefined)
                    continue;
                let unfinished = false;
                const query = services.sessionQuery;
                if (query !== undefined) {
                    try {
                        const observation = await query.observeSession(item.sessionId, { signal: abort.signal });
                        try {
                            if (observation.header.origin === 'subagent' || observation.header.origin === 'side')
                                continue;
                            unfinished = coldSessionHasUnfinishedGoal(observation.events);
                        }
                        finally {
                            observation[Symbol.dispose]();
                        }
                    }
                    catch {
                        failed = true;
                        continue;
                    }
                }
                if (!unfinished)
                    continue;
                try {
                    const resolved = await controller.resolveAgent(item.sessionId);
                    if (resolved.error !== undefined || resolved.agent === undefined) {
                        failed = true;
                        this.host.logger?.warn?.(`goal-controller: cold discovery could not restore session "${item.sessionId}": ${String(resolved.error ?? 'no agent')}`);
                    }
                    else {
                        await this.attach(resolved.agent);
                        resumed += 1;
                    }
                }
                catch (error) {
                    failed = true;
                    this.host.logger?.warn?.(`goal-controller: cold discovery could not restore session "${item.sessionId}": ${String(error)}`);
                }
            }
        }
        catch (error) {
            failed = true;
            this.host.logger?.warn?.(`goal-controller: cold discovery failed: ${String(error)}`);
        }
        this.discoveryInFlight = false;
        if (failed) {
            const delay = retryDelayMs(this.discoveryFailures, this.config.retryDelaysMs, this.random);
            this.discoveryFailures += 1;
            if (!this.stopped && this.discoveryTimer === undefined) {
                this.discoveryTimer = this.setTimer(() => {
                    this.discoveryTimer = undefined;
                    if (this.discoveryServices !== undefined) {
                        void this.discoverUnfinishedSessions(this.discoveryServices);
                    }
                }, delay);
            }
        }
        else {
            this.discoveryComplete = true;
            this.discoveryFailures = 0;
        }
        return resumed;
    }
}
function parseCompletionEvidence(args) {
    const raw = args.evidence;
    if (!Array.isArray(raw))
        return undefined;
    const evidence = [];
    for (const item of raw) {
        if (typeof item !== 'object' || item === null || Array.isArray(item))
            return undefined;
        const entry = item;
        if (typeof entry.criterion !== 'string' ||
            typeof entry.evidence !== 'string' ||
            typeof entry.kind !== 'string' ||
            !['file', 'workflow', 'check', 'assessment'].includes(entry.kind)) {
            return undefined;
        }
        if (entry.ref !== undefined && typeof entry.ref !== 'string')
            return undefined;
        if (entry.digest !== undefined && typeof entry.digest !== 'string')
            return undefined;
        if (entry.current !== undefined && typeof entry.current !== 'boolean')
            return undefined;
        if (entry.revision !== undefined &&
            (typeof entry.revision !== 'number' || !Number.isSafeInteger(entry.revision))) {
            return undefined;
        }
        evidence.push({
            criterion: entry.criterion,
            evidence: entry.evidence,
            kind: entry.kind,
            ...(typeof entry.ref === 'string' ? { ref: entry.ref } : {}),
            ...(typeof entry.digest === 'string' ? { digest: entry.digest } : {}),
            ...(typeof entry.current === 'boolean' ? { current: entry.current } : {}),
            ...(typeof entry.revision === 'number' ? { revision: entry.revision } : {}),
        });
    }
    return evidence;
}
function installCompletionTool(ctx, runtime) {
    const tools = ctx.get('tools');
    if (tools?.register === undefined)
        return;
    tools.register({
        name: 'goal_controller_propose_completion',
        description: 'Submit a completion proposal for the current goal with current structured evidence for every accepted criterion. The Goal Controller verifies it; this tool never marks the goal complete. Use kind "file" with a workspace-relative non-empty artifact ref (optional sha256 digest) or kind "workflow" with a ref under .dsh/workflows/records/ whose verdict is PASS.',
        parameters: {
            type: 'object',
            properties: {
                goal_id: { type: 'string', description: 'Current goal id from get_goal.' },
                revision: { type: 'integer', description: 'Current goal revision from get_goal.' },
                evidence: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            criterion: { type: 'string' },
                            evidence: { type: 'string' },
                            kind: { type: 'string', enum: ['file', 'workflow', 'check', 'assessment'] },
                            ref: { type: 'string' },
                            digest: { type: 'string' },
                            current: { type: 'boolean' },
                            revision: { type: 'integer' },
                        },
                        required: ['criterion', 'evidence', 'kind'],
                        additionalProperties: false,
                    },
                },
            },
            required: ['goal_id', 'revision', 'evidence'],
            additionalProperties: false,
        },
        output: {
            schema: {
                type: 'object',
                properties: { text: { type: 'string' } },
                required: ['text'],
            },
            render: (_args, value) => [
                { type: 'text', text: String(value.text ?? '') },
            ],
        },
        execute: async (rawArgs, exec) => {
            const agent = exec.agent;
            if (agent === undefined)
                throw new Error('goal_controller_propose_completion requires a calling agent');
            const args = typeof rawArgs === 'object' && rawArgs !== null && !Array.isArray(rawArgs)
                ? rawArgs
                : undefined;
            if (args === undefined)
                throw new Error('goal_controller_propose_completion requires an object argument');
            const goal = ctx.goals.get(agent);
            if (goal === undefined)
                throw new Error('No current goal exists; nothing was proposed.');
            if (args.goal_id !== goal.id || args.revision !== goal.revision) {
                throw new Error(`Stale goal reference; current goal is ${goal.id} revision ${goal.revision}. Refresh with get_goal and submit current evidence.`);
            }
            const evidence = parseCompletionEvidence(args);
            if (evidence === undefined) {
                throw new Error('evidence must be an array of objects with criterion, evidence, kind (file|workflow|check|assessment), and optional ref, digest, current, revision.');
            }
            await runtime.submitCompletionProposal(agent, evidence);
            return {
                text: `Completion proposal recorded for goal ${goal.id} revision ${goal.revision}; the Goal Controller will verify current evidence and return any unmet criteria.`,
            };
        },
    });
}
function hostFromContext(ctx) {
    return {
        agents: ctx.agents,
        goals: ctx.goals,
        sessions: ctx.sessions,
        logger: ctx.logger,
    };
}
/**
 * Decorate the existing `/goal` result with controller execution state.
 * The command stays owned by the native command-goal plugin; only its
 * rendered success text gains read-only projection lines.
 *
 * shortcut: wraps the public command service's execute method until DSH
 * exposes a native command-status extension; upgrade when that hook exists.
 */
export const EVALUATOR_TOOLS = Object.freeze(['read', 'grep', 'glob']);
const EVALUATOR_SCOPE_FAILURE_PREFIX = 'goal-controller: evaluator scope restriction failed';
/** Restrict every evaluator child to read-only tools before its first step. */
export function installEvaluatorScope(ctx, preset) {
    ctx.on('agent/created', ({ agent }) => {
        try {
            const header = agent.session.header;
            if (header?.origin !== 'subagent' || header.agentPreset !== preset)
                return undefined;
            const tools = agent.ctx.tools;
            if (typeof tools?.restrict !== 'function') {
                throw new Error('the evaluator child scope has no tools service');
            }
            const dispose = tools.restrict({ allow: [...EVALUATOR_TOOLS] });
            if (typeof dispose !== 'function') {
                throw new Error('the evaluator child scope restriction returned no disposer');
            }
            return undefined;
        }
        catch (error) {
            throw new Error(`${EVALUATOR_SCOPE_FAILURE_PREFIX}: ${error instanceof Error ? error.message : String(error)}`);
        }
    });
}
function safeStatusTime(value) {
    if (typeof value !== 'number' ||
        !Number.isFinite(value) ||
        Math.abs(value) > 8_640_000_000_000_000)
        return undefined;
    try {
        return new Date(value).toISOString();
    }
    catch {
        return undefined;
    }
}
export function installGoalStatusExtension(ctx, runtime) {
    const injectable = ctx;
    const install = (scope) => {
        const commands = scope.get('commands');
        if (commands === undefined || typeof commands.execute !== 'function')
            return;
        const original = commands.execute;
        const wrapped = async function (agent, line, attachments, signal) {
            const execution = await original.call(this, agent, line, attachments, signal);
            if (execution === undefined || execution.result.kind !== 'success')
                return execution;
            if (typeof line !== 'string' || !/^\/goal(?:\s|$)/u.test(line))
                return execution;
            const text = execution.result.text;
            if (typeof text !== 'string' ||
                !/^Goal(?: created| updated| paused| resumed)?\nStatus: /u.test(text)) {
                return execution;
            }
            const status = runtime.status(agent.id);
            if (status.state === 'absent')
                return execution;
            const lines = [`Execution: ${status.state}`];
            const nextDue = safeStatusTime(status.nextDueAt);
            if (status.state === 'RETRY_WAIT' && nextDue !== undefined) {
                lines.push(`Next automatic attempt: ${nextDue}`);
            }
            if (status.state === 'READY' && nextDue !== undefined) {
                lines.push(`Attempt due: ${nextDue}`);
            }
            if (status.requiredOwnerAction !== undefined) {
                lines.push(`Required owner action: ${status.requiredOwnerAction}`);
            }
            return {
                ...execution,
                result: { ...execution.result, text: `${text}\n${lines.join('\n')}` },
            };
        };
        commands.execute = wrapped;
        scope.effect(() => () => {
            if (commands.execute === wrapped)
                commands.execute = original;
        });
    };
    if (typeof injectable.inject === 'function')
        injectable.inject(['commands'], install);
    else
        install(ctx);
}
export function apply(ctx, config) {
    const resolved = resolveConfig(config);
    if (!resolved.enabled)
        return;
    const evaluatorServices = createGoalEvaluatorServices({
        policy: resolved.evaluator,
        timeoutMs: resolved.verificationTimeoutMs,
        probes: resolved.ownerDependencyProbes,
        getAgent: (sessionId) => ctx.agents.get(sessionId),
        getSubagents: () => ctx.get('subagents'),
        mechanicalVerify: verifyMechanicalEvidence,
        workspaceOf: (agent) => {
            const cwd = agent?.session?.header?.cwd;
            return typeof cwd === 'string' && cwd.length > 0 ? cwd : undefined;
        },
    });
    if (resolved.mountProviders) {
        const provideIfAbsent = (serviceName, value) => {
            try {
                if (ctx.get(serviceName) === undefined)
                    ctx.provide(serviceName, value);
            }
            catch {
                // A mounted provider owns the service; keep this instance contained.
            }
        };
        provideIfAbsent('goalControllerVerifier', evaluatorServices.verifier);
        provideIfAbsent('goalControllerBlockerVerifier', evaluatorServices.blockerVerifier);
        provideIfAbsent('goalControllerBlockerResolver', evaluatorServices.blockerResolver);
        provideIfAbsent('goalControllerIndependentWorkAssessor', evaluatorServices.independentWorkAssessor);
    }
    installEvaluatorScope(ctx, resolved.evaluator.preset);
    const runtime = new GoalControllerRuntime(hostFromContext(ctx), config, {
        storeFactory: () => {
            const facility = ctx.get('storageDomain');
            return facility === undefined ? Promise.resolve(undefined) : DomainRecordStore.open(facility);
        },
        resolveBlocker: (input) => {
            const resolver = ctx.get('goalControllerBlockerResolver');
            if (resolver?.resolve === undefined)
                return 'unknown';
            return resolver.resolve(input);
        },
        blockerCheck: (input) => {
            const checker = ctx.get('goalControllerBlockerVerifier');
            if (checker?.verify === undefined) {
                // The optional independent check is not mounted: structural proposal
                // validation still applies without refusing every owner-only dependency.
                return undefined;
            }
            return checker.verify(input);
        },
        independentWorkCheck: (input) => {
            const assessor = ctx.get('goalControllerIndependentWorkAssessor');
            if (assessor?.assess === undefined)
                return Promise.resolve(undefined);
            return assessor.assess(input);
        },
        completionGuard: (input) => {
            const guard = (ctx.get('workflowsGoalGuard') ?? ctx.get('goalControllerCompletionGuard'));
            if (guard?.check === undefined) {
                if (ctx.get('workflowsDefinitions') !== undefined) {
                    return 'goal completion refused: the Workflows completion guard is unavailable; the goal stays active.';
                }
                return undefined;
            }
            return guard.check(input);
        },
        externalVerifier: () => ctx.get('goalControllerVerifier'),
    });
    const injectable = ctx;
    const service = {
        notify: (sessionId, event) => runtime.notify(sessionId, event),
        status: (sessionId) => runtime.status(sessionId),
        record: (sessionId) => runtime.record(sessionId),
    };
    try {
        ctx.provide('goalController', service);
    }
    catch {
        // A duplicate provider is contained: the existing instance owns the service.
    }
    installCompletionTool(ctx, runtime);
    installGoalStatusExtension(ctx, runtime);
    ctx.on('agent/created', async ({ agent }) => {
        await runtime.attach(agent);
    });
    ctx.on('agent/disposed', ({ agent }) => {
        runtime.detach(agent.id);
    });
    ctx.on('agent/status', ({ agent, status }) => {
        runtime.onAgentStatus(agent, status);
    });
    ctx.on('agent/error', ({ agent }) => {
        runtime.onAgentError(agent);
    });
    ctx.on('agent/inbox/inserted', ({ agent, message }) => {
        runtime.onInboxInserted(agent, message);
    });
    ctx.on('session/event', (session, event) => {
        runtime.onSessionEvent(session, event);
    });
    ctx.on('goal/changed', ({ agent, change }) => {
        runtime.onGoalChanged(agent, change);
    });
    ctx.on('agent/pre-step', async (payload, next) => runtime.preStep(payload, next));
    ctx.on('tools/pre-execute', async (exec, next) => runtime.preTool(exec, next));
    ctx.on('tools/result', (exec, result) => {
        runtime.onToolResult(exec, result);
    });
    ctx.effect(() => () => {
        runtime.dispose();
    }, 'goal-controller lifecycle');
    const startDiscovery = () => {
        const discovery = ctx.get('sessionController');
        const query = ctx.get('sessionQuery');
        if (discovery === undefined)
            return;
        void runtime.discoverUnfinishedSessions({
            sessionController: discovery,
            ...(query === undefined ? {} : { sessionQuery: query }),
        });
    };
    if (typeof injectable.inject === 'function') {
        injectable.inject(['sessionController'], () => {
            startDiscovery();
        });
    }
    else {
        startDiscovery();
    }
    // Invariant check is exposed for acceptance diagnostics without mutating runtime state.
    void invariantViolations;
    void projectPhase;
    void validateBlockerProposal;
}
