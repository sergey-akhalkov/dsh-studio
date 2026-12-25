/**
 * Pure Goal Controller state, validation, and ordered decision policy.
 *
 * Everything in this module is synchronous and side-effect free: persistence,
 * Goal Service mutations, timers, and round dispatch belong to the Host entry.
 */
export const EXECUTION_STATES = [
    'READY',
    'RUNNING',
    'RETRY_WAIT',
    'WAITING_USER',
    'PAUSED',
    'COMPLETED',
];
export const DEFAULT_RETRY_DELAYS_MS = [5000, 15000, 60000, 300000, 900000];
export const DEFAULT_LEASE_MS = 120000;
export const DEFAULT_RECONCILE_INTERVAL_MS = 30000;
export const DEFAULT_ROUND_CEILING_INCREMENT = 1000;
export const BLOCKER_CATEGORIES = [
    'payment',
    'login',
    'mfa',
    'physical-access',
    'owner-held-data',
    'authority',
];
const FAILURE_OUTCOMES = new Set([
    'max-tokens',
    'aborted-technical',
    'provider-error',
    'queue-rejected',
    'prompt-rejected',
    'persistence-failure',
    'worker-error',
    'guard-reset',
    'unknown',
]);
export function classifyTurnEnd(reason) {
    if (reason.kind === 'completed')
        return { outcome: 'completed' };
    if (reason.kind === 'max-tokens')
        return { outcome: 'max-tokens', detail: 'turn reached max-tokens' };
    if (reason.kind === 'aborted') {
        const cause = typeof reason.reason?.kind === 'string' ? reason.reason.kind : 'unknown';
        if (cause === 'user')
            return { outcome: 'aborted-user', detail: 'owner stopped the turn' };
        const hookReason = typeof reason.reason?.reason === 'string' ? reason.reason.reason : undefined;
        return {
            outcome: 'aborted-technical',
            detail: hookReason === undefined
                ? `turn aborted (${cause})`
                : `turn aborted (${cause}): ${hookReason}`,
        };
    }
    if (reason.kind === 'error') {
        const error = reason.error;
        const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
        const message = typeof error?.message === 'string' ? error.message : 'turn error';
        const retryAfterMs = typeof error?.providerRetryAfterMs === 'number' &&
            Number.isFinite(error.providerRetryAfterMs) &&
            error.providerRetryAfterMs > 0
            ? error.providerRetryAfterMs
            : undefined;
        return {
            outcome: 'provider-error',
            detail: `${code}: ${message}`,
            ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
        };
    }
    return { outcome: 'unknown', detail: `turn ended with reason "${String(reason.kind)}"` };
}
export function projectPhase(state) {
    switch (state) {
        case 'READY':
        case 'RUNNING':
        case 'RETRY_WAIT':
            return 'active';
        case 'WAITING_USER':
            return 'blocked';
        case 'PAUSED':
            return 'paused';
        case 'COMPLETED':
            return 'complete';
    }
}
export function hasAutomaticAction(record) {
    switch (record.state) {
        case 'READY':
            return (record.verification === undefined || record.verification.result?.unavailable === undefined);
        case 'RUNNING':
            return record.attempt !== undefined;
        case 'RETRY_WAIT':
            return typeof record.nextDueAt === 'number';
        case 'WAITING_USER':
        case 'PAUSED':
        case 'COMPLETED':
            return false;
    }
}
/** Report invariant violations for the unfinished-goal obligation. */
export function invariantViolations(record, now) {
    const problems = [];
    if (record.state === 'RUNNING' && record.attempt === undefined) {
        problems.push('RUNNING without an attempt');
    }
    if (record.state === 'READY' && record.attempt !== undefined) {
        problems.push('READY with an outstanding attempt');
    }
    if (record.state === 'READY' && record.nextDueAt !== undefined && record.nextDueAt > now) {
        problems.push('READY with a future due time');
    }
    if (record.state === 'RETRY_WAIT' &&
        (record.nextDueAt === undefined || !Number.isFinite(record.nextDueAt))) {
        problems.push('RETRY_WAIT without a finite due time');
    }
    if (record.state === 'WAITING_USER' && record.blocker === undefined) {
        problems.push('WAITING_USER without a validated blocker');
    }
    if (record.state === 'COMPLETED' &&
        (record.attempt !== undefined || record.blocker !== undefined)) {
        problems.push('COMPLETED with an outstanding attempt or blocker');
    }
    if (record.blocker !== undefined && record.blocker.revision !== record.revision) {
        problems.push('blocker is not bound to the current revision');
    }
    if (record.attempt !== undefined &&
        (record.attempt.goalId !== record.goalId || record.attempt.revision !== record.revision)) {
        problems.push('attempt is not bound to the current goal revision');
    }
    return problems;
}
export function retryDelayMs(retryCount, delaysMs = DEFAULT_RETRY_DELAYS_MS, random = Math.random) {
    const list = delaysMs.length > 0 ? delaysMs : DEFAULT_RETRY_DELAYS_MS;
    const index = Math.max(0, Math.min(retryCount, list.length - 1));
    const base = list[index];
    const jitter = base * 0.1 * (Math.max(0, Math.min(1, random())) * 2 - 1);
    return Math.max(1, Math.round(base + jitter));
}
export function parseBlockerProposal(raw) {
    let value = raw;
    if (typeof raw === 'string') {
        const text = raw.trim();
        if (text.length === 0)
            return {
                ok: false,
                reason: 'blocked_reason must contain a structured JSON owner-only blocker proposal',
            };
        try {
            value = JSON.parse(text);
        }
        catch {
            return {
                ok: false,
                reason: 'blocked_reason must be valid JSON with the structured blocker fields',
            };
        }
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return {
            ok: false,
            reason: 'blocked_reason must be a JSON object with the structured blocker fields',
        };
    }
    return { ok: true, proposal: value };
}
function nonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}
const MAX_DATE_MS = 8_640_000_000_000_000;
function validTimestamp(value) {
    return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_DATE_MS;
}
function formatIsoTime(value) {
    if (!validTimestamp(value))
        return undefined;
    try {
        return new Date(value).toISOString();
    }
    catch {
        return undefined;
    }
}
function nonEmptyStringArray(value) {
    return Array.isArray(value) && value.length > 0 && value.every(nonEmptyString);
}
function substantialString(value, minimum) {
    return typeof value === 'string' && value.trim().length >= minimum;
}
function substantialStringArray(value, minimum) {
    return (Array.isArray(value) &&
        value.length > 0 &&
        value.every((entry) => substantialString(entry, minimum)));
}
/** Strict wire contract for an independent blocker check conclusion. */
export function normalizeBlockerCheck(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return undefined;
    const check = value;
    const keys = Object.keys(check);
    if (typeof check.ok !== 'boolean')
        return undefined;
    if (keys.some((key) => !['ok', 'reason', 'unavailable'].includes(key)))
        return undefined;
    if (check.ok) {
        return keys.length === 1 ? { ok: true } : undefined;
    }
    if (check.unavailable === true) {
        if (check.reason !== undefined && !nonEmptyString(check.reason))
            return undefined;
        return {
            ok: false,
            unavailable: true,
            ...(typeof check.reason === 'string' ? { reason: check.reason.trim() } : {}),
        };
    }
    if (check.unavailable !== undefined)
        return undefined;
    if (!nonEmptyString(check.reason))
        return undefined;
    return { ok: false, reason: check.reason.trim() };
}
/** Strict wire contract for mechanical, external, and semantic verification results. */
export function normalizeVerificationResult(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return undefined;
    const result = value;
    const allowed = [
        'verified',
        'missing',
        'semanticNeeded',
        'mechanicalGaps',
        'optionalImprovements',
        'malformed',
        'unavailable',
        'scopeChanges',
    ];
    if (Object.keys(result).some((key) => !allowed.includes(key)))
        return undefined;
    if (typeof result.verified !== 'boolean')
        return undefined;
    for (const field of [
        'missing',
        'semanticNeeded',
        'mechanicalGaps',
        'optionalImprovements',
        'scopeChanges',
    ]) {
        const entry = result[field];
        if (entry !== undefined &&
            (!Array.isArray(entry) || !entry.every((item) => typeof item === 'string')))
            return undefined;
    }
    for (const field of ['malformed', 'unavailable']) {
        if (result[field] !== undefined && typeof result[field] !== 'boolean')
            return undefined;
    }
    const malformed = result.malformed === true;
    const unavailable = result.unavailable === true;
    if (malformed && unavailable)
        return undefined;
    const missing = result.missing ?? [];
    if (result.verified === true) {
        if (malformed ||
            unavailable ||
            missing.length > 0 ||
            (result.mechanicalGaps?.length ?? 0) > 0 ||
            (result.semanticNeeded?.length ?? 0) > 0)
            return undefined;
    }
    else if (!malformed && !unavailable && missing.length === 0) {
        return undefined;
    }
    return result;
}
export function validateBlockerProposal(proposal, goal, now, check) {
    if (typeof proposal.revision === 'number' && proposal.revision !== goal.revision) {
        return {
            ok: false,
            reason: 'blocker proposal references a stale goal revision',
            nextAction: 'Re-evaluate the current goal revision and continue authorized work.',
        };
    }
    const category = proposal.category;
    if (typeof category !== 'string' ||
        !BLOCKER_CATEGORIES.includes(category)) {
        return {
            ok: false,
            reason: `unsupported blocker category "${String(category)}"; eligible categories are ${BLOCKER_CATEGORIES.join(', ')}`,
            nextAction: 'Continue diagnosis and authorized work; propose a blocker only for an eligible owner-only action.',
        };
    }
    if (!substantialString(proposal.action, 8)) {
        return {
            ok: false,
            reason: 'blocker proposal is missing a concrete owner action',
            nextAction: 'Identify the exact owner action and continue independent work.',
        };
    }
    if (!substantialString(proposal.ownerOnlyReason, 12)) {
        return {
            ok: false,
            reason: 'blocker proposal is missing why only the owner can perform the action',
            nextAction: 'Investigate authorized alternatives and provide concrete evidence.',
        };
    }
    if (!substantialStringArray(proposal.alternativesChecked, 6)) {
        return {
            ok: false,
            reason: 'blocker proposal is missing the alternatives checked',
            nextAction: 'Check authorized alternatives, record them, and continue the best authorized route.',
        };
    }
    if (!substantialStringArray(proposal.dependentWork, 6)) {
        return {
            ok: false,
            reason: 'blocker proposal is missing the remaining work that depends on the owner action',
            nextAction: 'List all remaining dependent work or continue the independent work.',
        };
    }
    if (!substantialStringArray(proposal.evidence, 8)) {
        return {
            ok: false,
            reason: 'blocker proposal is missing supporting evidence',
            nextAction: 'Gather current evidence for the dependency and continue investigation.',
        };
    }
    if (typeof proposal.independentWorkRemaining !== 'boolean') {
        return {
            ok: false,
            reason: 'blocker proposal must state whether independent work remains',
            nextAction: 'Inspect remaining work and continue any authorized independent steps.',
        };
    }
    if (proposal.independentWorkRemaining) {
        return {
            ok: false,
            reason: `independent work remains while owner action (${category}: ${proposal.action}) is outstanding`,
            nextAction: `Continue authorized independent work; keep the owner dependency (${category}: ${proposal.action}) pending without performing protected actions.`,
        };
    }
    if (check === undefined) {
        return {
            ok: false,
            reason: 'owner-only dependency is not independently confirmed; a model assertion alone cannot establish a blocker',
            nextAction: 'Continue diagnosis and authorized work; submit an owner-only blocker only when independent evidence confirms the required owner action.',
        };
    }
    const conclusion = normalizeBlockerCheck(check);
    if (conclusion === undefined) {
        return {
            ok: false,
            reason: 'independent blocker validation returned a malformed conclusion',
            nextAction: 'Retry blocker validation automatically; continue safe authorized work meanwhile.',
            retryable: true,
        };
    }
    if (conclusion.unavailable === true) {
        return {
            ok: false,
            reason: 'independent validation is unavailable and supplies no blocker evidence',
            nextAction: 'Retry blocker validation automatically; continue safe authorized work meanwhile.',
            retryable: true,
        };
    }
    if (!conclusion.ok) {
        return {
            ok: false,
            reason: conclusion.reason ?? 'independent blocker check rejected the proposal',
            nextAction: 'Continue authorized work or diagnosis instead of waiting for the owner.',
        };
    }
    return {
        ok: true,
        blocker: {
            category: category,
            action: proposal.action.trim(),
            ownerOnlyReason: proposal.ownerOnlyReason.trim(),
            alternativesChecked: proposal.alternativesChecked.map((value) => value.trim()),
            dependentWork: proposal.dependentWork.map((value) => value.trim()),
            evidence: proposal.evidence.map((value) => value.trim()),
            validatedAt: now,
            revision: goal.revision,
        },
    };
}
/** Default mechanical verification: current structured evidence must cover every criterion. */
export function defaultVerify(goal, criteria, verification) {
    if (verification.revision !== goal.revision) {
        return {
            verified: false,
            missing: ['completion evidence was produced for a stale goal revision'],
        };
    }
    const missing = [];
    for (const criterion of criteria) {
        const covered = verification.evidence.some((entry) => {
            if (entry.kind === 'checkpoint')
                return false;
            if (entry.current === false)
                return false;
            if (entry.revision !== undefined && entry.revision !== goal.revision)
                return false;
            if (entry.criterion.trim() !== criterion.trim())
                return false;
            if (entry.evidence.trim().length < 4)
                return false;
            if ((entry.kind === 'file' || entry.kind === 'workflow') && !nonEmptyString(entry.ref))
                return false;
            return true;
        });
        if (!covered)
            missing.push(criterion);
    }
    return missing.length === 0 ? { verified: true } : { verified: false, missing };
}
function criteriaFor(objective) {
    const normalized = objective.trim().replace(/\s+/gu, ' ');
    if (normalized.length === 0)
        return [objective];
    if (/^(?:without\b|documentation only\b|write documentation only\b)/iu.test(normalized)) {
        return [normalized];
    }
    const parts = normalized.split(/(\s+and\s+|;\s*|\r?\n+)/iu);
    const firstVerb = normalized.match(/^([A-Za-z-]+)\b/u)?.[1];
    const outputVerb = firstVerb !== undefined &&
        /^(?:add|append|build|create|generate|make|produce|save|write)$/iu.test(firstVerb);
    const imperative = /^(?:then\s+)?(?:add|append|build|create|delete|deliver|describe|document|draft|edit|ensure|execute|explain|finish|fix|generate|implement|include|make|modify|obtain|pass|perform|prepare|produce|publish|refactor|remove|rename|replace|run|save|ship|test|update|verify|write)(?=\s|$|[;:!?]|\.(?:\s|$))/iu;
    const standalonePiece = /^(?:(?:a|an|the)\s+(?:detailed\s+|complete\s+|full\s+)?)?[A-Za-z0-9_.-]+(?:\.[A-Za-z0-9]+|\/[^\s]+)(?:\s|$)/iu;
    const qualifier = /\b(?:but|keep|keeps|keeping|kept|while|whilst|preserve|preserves|retain|retains|leave|leaves|except|without|not|unless|from|with|including|containing|read-only|reading|following|by|using|into|onto|template|reference|source|files?|inputs?|materials?)\b/iu;
    const filePiece = /^[A-Za-z0-9_./\\-]+\.[A-Za-z0-9]+(?:\s|$|[,;])/u;
    const bareFilename = /^(?:[A-Z][A-Z0-9_]+|[A-Za-z0-9_-]+\.[A-Za-z0-9]+)$/u;
    const sourceBare = /^[A-Za-z0-9_.-]+$/u;
    const criteria = [];
    let separator = '';
    for (let partIndex = 0; partIndex < parts.length; partIndex += 1) {
        const raw = parts[partIndex] ?? '';
        if (partIndex % 2 === 1) {
            separator = raw;
            continue;
        }
        const piece = raw.trim();
        if (piece.length === 0)
            continue;
        const previous = criteria.at(-1);
        const sourceQualified = previous !== undefined && qualifier.test(previous);
        const clauseBreak = /[;\r\n]/u.test(separator);
        const proceduralDescription = previous !== undefined &&
            !clauseBreak &&
            /\b(?:explain|describe|document)\s+how\b/iu.test(previous);
        const descriptiveContext = previous !== undefined && !clauseBreak && /\b(?:explain|describe|document)\b/iu.test(previous);
        const independentReviewCommand = /^(?:then\s+)?(?:run|perform|execute|obtain|get|complete|ensure|verify|pass)\b[^.;]*\b(?:task|spec|integration)-review\b/iu.test(piece);
        const descriptiveContinuation = proceduralDescription || (descriptiveContext && !independentReviewCommand);
        const sourceItem = previous !== undefined &&
            sourceQualified &&
            (filePiece.test(piece) || bareFilename.test(piece) || sourceBare.test(piece));
        if (criteria.length === 0) {
            criteria.push(piece);
        }
        else if (descriptiveContinuation || sourceItem) {
            criteria[criteria.length - 1] = `${criteria[criteria.length - 1]} and ${piece}`;
        }
        else if (imperative.test(piece)) {
            criteria.push(piece);
        }
        else if (standalonePiece.test(piece) && !sourceQualified) {
            criteria.push(outputVerb && firstVerb !== undefined ? `${firstVerb} ${piece}` : piece);
        }
        else {
            criteria[criteria.length - 1] = `${criteria[criteria.length - 1]} and ${piece}`;
        }
    }
    return criteria;
}
export function createRecord(sessionId, goal, now, explicitRoundLimit) {
    return {
        v: 1,
        sessionId,
        goalId: goal.id,
        revision: goal.revision,
        objective: goal.objective,
        criteria: criteriaFor(goal.objective),
        state: 'READY',
        nextDueAt: undefined,
        nextAction: 'Start or continue the next concrete step toward the accepted objective.',
        lastDecision: { at: now, code: 'created', reason: 'goal created' },
        corrections: [],
        progress: [],
        retryCount: 0,
        repeatedFailureCount: 0,
        ...(explicitRoundLimit === undefined ? {} : { explicitRoundLimit }),
    };
}
function boundedPush(list, value, max = 8) {
    const trimmed = value.trim();
    if (trimmed.length === 0)
        return list;
    const next = [...list.filter((item) => item !== trimmed), trimmed];
    return next.length > max ? next.slice(next.length - max) : next;
}
function withDefined(record, patch) {
    const next = { ...record };
    for (const [key, value] of Object.entries(patch)) {
        if (value === undefined)
            delete next[key];
        else
            next[key] = value;
    }
    return next;
}
/** Normalize a workspace resource name for uncertainty identity checks. */
export function normalizeEffectResource(value) {
    return value.trim().replaceAll('\\', '/').replace(/^\.\//u, '').replace(/^\/+/u, '').toLowerCase();
}
function normalizeUncertainEffect(value) {
    if (typeof value === 'string' && value.trim().length > 0)
        return { tool: value.trim() };
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return undefined;
    const entry = value;
    if (typeof entry.tool !== 'string' || entry.tool.trim().length === 0)
        return undefined;
    return {
        tool: entry.tool.trim(),
        ...(typeof entry.resource === 'string' && entry.resource.trim().length > 0
            ? { resource: normalizeEffectResource(entry.resource) }
            : {}),
        ...(typeof entry.fingerprint === 'string' && entry.fingerprint.trim().length > 0
            ? { fingerprint: entry.fingerprint.trim() }
            : {}),
    };
}
function effectKey(effect) {
    return `${effect.tool}\u0000${effect.resource ?? ''}\u0000${effect.fingerprint ?? ''}`;
}
function mergeUncertainEffects(existing, incoming) {
    const result = [];
    const seen = new Set();
    for (const raw of [...(existing ?? []), ...(incoming ?? [])]) {
        const effect = normalizeUncertainEffect(raw);
        if (effect === undefined)
            continue;
        const key = effectKey(effect);
        if (seen.has(key))
            continue;
        seen.add(key);
        result.push(effect);
    }
    return result.length === 0 ? undefined : result;
}
function clearUncertainResources(record, resources) {
    if (resources === undefined || resources.length === 0)
        return record;
    const normalized = new Set(resources.map(normalizeEffectResource).filter((value) => value !== ''));
    if (normalized.size === 0)
        return record;
    const existing = record.uncertainEffects;
    if (existing === undefined || existing.length === 0)
        return record;
    const remaining = [];
    for (const raw of existing) {
        const effect = normalizeUncertainEffect(raw);
        if (effect === undefined)
            continue;
        if (effect.resource !== undefined && normalized.has(effect.resource))
            continue;
        remaining.push(effect);
    }
    if (remaining.length === existing.length)
        return record;
    return withDefined(record, {
        uncertainEffects: remaining.length === 0 ? undefined : remaining,
    });
}
function effectMatchesVerifiedResource(effect, resource) {
    if (resource === undefined || resource.trim() === '')
        return false;
    return effect.resource !== undefined && effect.resource === normalizeEffectResource(resource);
}
function applyPendingTechnicalWait(record, now) {
    const wait = record.technicalWaitUntil;
    if (wait === undefined)
        return record;
    if (wait <= now)
        return withDefined(record, { technicalWaitUntil: undefined });
    if (record.state === 'PAUSED' ||
        record.state === 'COMPLETED' ||
        record.state === 'WAITING_USER' ||
        record.attempt !== undefined) {
        return record;
    }
    const waitAction = `Wait for the external technical condition until ${formatIsoTime(wait) ?? 'the scheduled time'}, then continue automatically.`;
    const nextAction = record.nextAction ?? waitAction;
    if (record.state === 'RETRY_WAIT') {
        return withDefined(record, {
            nextDueAt: Math.max(record.nextDueAt ?? now, wait),
            nextAction,
            lastDecision: {
                at: now,
                code: 'technical-wait',
                reason: 'technical wait preserved across round completion',
            },
        });
    }
    return withDefined(record, {
        state: 'RETRY_WAIT',
        nextDueAt: wait,
        nextAction,
        lastDecision: {
            at: now,
            code: 'technical-wait',
            reason: 'technical wait preserved across round completion',
        },
    });
}
function revisionReset(previous, goal, now, options, operation, eventKind) {
    // An objective edit invalidates obsolete attempts, blockers, and verification.
    // Explicit pauses survive edits; everything else is re-evaluated.
    const explicitResume = options.ownerResumePending !== true &&
        (options.ownerResumeConfirmed === true || eventKind === 'owner-resume');
    const paused = goal.phase === 'paused' ||
        (previous.state === 'PAUSED' && goal.phase === 'active' && !explicitResume);
    const base = createRecord(previous.sessionId, goal, now, options.explicitRoundLimit ?? previous.explicitRoundLimit);
    const state = goal.phase === 'complete' ? 'COMPLETED' : paused ? 'PAUSED' : 'READY';
    const next = {
        ...base,
        state,
        nextAction: state === 'PAUSED'
            ? undefined
            : state === 'COMPLETED'
                ? undefined
                : options.ownerResumePending === true
                    ? 'The explicit owner resume command is still in progress; admission is deferred.'
                    : operation === 'edit'
                        ? `Evaluate the edited objective at revision ${goal.revision} and take the next concrete step with current evidence.`
                        : base.nextAction,
        lastDecision: {
            at: now,
            code: options.ownerResumePending === true
                ? 'owner-resume-pending'
                : operation === 'edit'
                    ? 'objective-edited'
                    : 'revision-changed',
            reason: options.ownerResumePending === true
                ? 'explicit owner resume command is not confirmed yet'
                : operation === 'edit'
                    ? 'objective edited; prior attempt, blocker, and verification invalidated'
                    : `goal advanced to revision ${goal.revision}`,
        },
        ...(state === 'PAUSED' ? { pausedAt: now } : {}),
        ...(state === 'COMPLETED' ? { completedAt: now } : {}),
    };
    return next;
}
function settleAttempt(record) {
    const attempt = record.attempt;
    if (attempt === undefined)
        return record;
    return withDefined(record, { attempt: undefined, lastAttemptId: attempt.id });
}
function outcomeFailureSignature(outcome, detail) {
    return `${outcome}:${(detail ?? '').trim().toLowerCase()}`;
}
function failureNextAction(goal, outcome, detail, repeated) {
    if (outcome === 'max-tokens') {
        return 'Restore working context (compaction or a verified-progress summary) and resume from the last verified progress without repeating completed work.';
    }
    if (repeated) {
        return `Diagnose the repeated ${outcome} failure (${detail ?? 'no detail'}): inspect actual artifacts and progress, change the approach or decompose the objective, and do not repeat the same unsuccessful step.`;
    }
    if (outcome === 'provider-error' ||
        outcome === 'queue-rejected' ||
        outcome === 'prompt-rejected' ||
        outcome === 'persistence-failure' ||
        outcome === 'worker-error' ||
        outcome === 'aborted-technical' ||
        outcome === 'guard-reset') {
        return `Recover from ${outcome}${detail === undefined ? '' : ` (${detail})`}: verify persisted state and artifacts, then take a safe corrective step toward revision ${goal.revision}.`;
    }
    return `Diagnose the unknown round outcome and inspect the session log and artifacts before taking the next safe step toward: ${goal.objective}`;
}
function applyFailureOutcome(record, goal, outcome, detail, now, options, effects) {
    const signature = outcomeFailureSignature(outcome, detail);
    const repeated = record.lastFailureSignature === signature;
    const repeatedFailureCount = repeated ? record.repeatedFailureCount + 1 : 1;
    const retryCount = record.retryCount + 1;
    const delay = retryDelayMs(retryCount - 1, options.retryDelaysMs, options.random);
    const knownDue = options.retryAfterAt;
    const dueAt = validTimestamp(knownDue) ? Math.max(now, knownDue) : now + delay;
    const nextAction = failureNextAction(goal, outcome, detail, repeated && repeatedFailureCount >= 2);
    const uncertainEffects = mergeUncertainEffects(record.uncertainEffects, effects);
    return withDefined(record, {
        state: 'RETRY_WAIT',
        nextDueAt: dueAt,
        nextAction,
        retryCount,
        lastFailureSignature: signature,
        repeatedFailureCount,
        ...(uncertainEffects === undefined ? {} : { uncertainEffects }),
        lastDecision: {
            at: now,
            code: 'technical-retry',
            reason: `${outcome} failure scheduled for automatic retry`,
            ...(detail === undefined ? {} : { detail }),
        },
    });
}
function applyCompletedOutcome(record, goal, now, evidence, failedApproach, failureDetail) {
    let progress = record.progress;
    for (const item of evidence ?? [])
        progress = boundedPush(progress, item);
    if (failedApproach !== undefined && failedApproach.trim() !== '') {
        const approach = failedApproach.trim();
        const noEffect = approach.toLowerCase().includes('no-effect');
        const detail = failureDetail?.trim() ||
            (noEffect ? 'no observable progress or concrete action' : 'tool reported an error');
        const signature = `${approach.toLowerCase()} \u2192 ${detail.toLowerCase()}`;
        const repeated = record.lastFailureSignature === signature;
        const repeatedFailureCount = repeated ? record.repeatedFailureCount + 1 : 1;
        const nextAction = repeatedFailureCount >= 2
            ? noEffect
                ? `Diagnose the repeated ineffective approach (${approach}; ${detail}): inspect the actual result, change the approach or decompose the objective, and do not repeat the same unsuccessful action.`
                : `Diagnose the repeated tool failure (${approach}; ${detail}): inspect the actual error, change the approach or decompose the objective, and do not repeat the same unsuccessful action.`
            : noEffect
                ? `The round completed but made no confirmed progress (${approach}; ${detail}). Inspect the result and adjust the approach before continuing toward revision ${goal.revision}.`
                : `The round completed but this action failed (${approach}; ${detail}). Inspect the error and adjust the approach before continuing toward revision ${goal.revision}.`;
        return withDefined(record, {
            state: 'READY',
            nextDueAt: now,
            retryCount: 0,
            lastFailureSignature: signature,
            repeatedFailureCount,
            progress,
            nextAction: record.verification !== undefined
                ? 'Verify the completion proposal against the accepted criteria for the current revision.'
                : nextAction,
            lastDecision: {
                at: now,
                code: repeatedFailureCount >= 2 ? 'ineffective-approach' : 'round-completed-with-tool-failure',
                reason: repeatedFailureCount >= 2
                    ? noEffect
                        ? 'repeated identical ineffective approach without confirmed progress; strategy change required'
                        : 'repeated identical tool failure without confirmed progress; strategy change required'
                    : noEffect
                        ? 'round completed without confirmed progress; diagnostic follow-up required'
                        : 'round completed with a failed tool action; diagnostic follow-up required',
                detail,
            },
        });
    }
    return withDefined(record, {
        state: 'READY',
        nextDueAt: now,
        retryCount: 0,
        lastFailureSignature: undefined,
        repeatedFailureCount: 0,
        progress,
        nextAction: record.verification !== undefined
            ? 'Verify the completion proposal against the accepted criteria for the current revision.'
            : `Assess actual progress and take the next concrete step toward the accepted objective at revision ${goal.revision}: ${goal.objective}`,
        lastDecision: {
            at: now,
            code: 'round-completed',
            reason: 'round ended; continue toward the objective',
        },
    });
}
function reconcileGoalState(previous, goal, event, options) {
    const now = options.now;
    if (previous !== undefined &&
        previous.goalId === goal.id &&
        previous.revision !== goal.revision &&
        (previous.objective !== goal.objective || options.objectiveChanged === true)) {
        previous = withDefined(previous, {
            blocker: undefined,
            outstandingDependency: undefined,
            pendingWorkerEvidence: undefined,
            verification: undefined,
        });
    }
    if (previous !== undefined &&
        previous.goalId === goal.id &&
        previous.revision === goal.revision) {
        const authoritativeCriteria = criteriaFor(goal.objective);
        const objectiveChanged = previous.objective !== goal.objective || options.objectiveChanged === true;
        const criteriaMismatch = previous.criteria.length !== authoritativeCriteria.length ||
            previous.criteria.some((criterion, index) => criterion !== authoritativeCriteria[index]);
        if (objectiveChanged) {
            previous = withDefined(previous, {
                objective: goal.objective,
                criteria: authoritativeCriteria,
                blocker: undefined,
                outstandingDependency: undefined,
                pendingWorkerEvidence: undefined,
                verification: undefined,
                lastDecision: {
                    at: now,
                    code: 'objective-edited',
                    reason: 'objective changed; prior dependency, worker evidence, and verification invalidated',
                },
            });
        }
        else if (criteriaMismatch) {
            previous = withDefined(previous, {
                objective: goal.objective,
                criteria: authoritativeCriteria,
                verification: undefined,
                lastDecision: {
                    at: now,
                    code: 'criteria-restored',
                    reason: 'stored criteria did not match the authoritative goal objective; verification invalidated',
                },
            });
        }
        if (previous.verification !== undefined &&
            previous.verification.proposalRevision !== goal.revision &&
            previous.state !== 'COMPLETED') {
            previous = withDefined(previous, {
                verification: undefined,
                lastDecision: {
                    at: now,
                    code: 'verification-invalidated',
                    reason: 'pending verification belonged to an older goal revision',
                },
            });
        }
    }
    if (previous === undefined || previous.goalId !== goal.id) {
        let record = createRecord(previous?.sessionId ?? options.sessionId ?? '', goal, now, options.explicitRoundLimit);
        if (goal.phase === 'paused') {
            record = withDefined(record, {
                state: 'PAUSED',
                pausedAt: now,
                nextAction: undefined,
                lastDecision: { at: now, code: 'paused', reason: 'goal phase is paused' },
            });
        }
        else if (goal.phase === 'complete') {
            record = withDefined(record, {
                state: 'COMPLETED',
                completedAt: now,
                nextAction: undefined,
                lastDecision: { at: now, code: 'completed', reason: 'goal phase is complete' },
            });
        }
        else if (goal.phase === 'blocked') {
            return reconcileBlockedGoal(record, goal, event, options, true, options.ownerBlockStale !== true);
        }
        return { record, changed: previous === undefined || previous.goalId !== goal.id };
    }
    if (previous.revision !== goal.revision) {
        const operation = event.kind === 'goal-changed' ? event.operation : undefined;
        let record = revisionReset(previous, goal, now, options, operation, event.kind);
        const cancelAttempt = previous.attempt !== undefined;
        if (goal.phase === 'blocked') {
            if (event.kind !== 'goal-changed' &&
                previous.state === 'WAITING_USER' &&
                previous.blocker !== undefined &&
                previous.objective === goal.objective &&
                options.ownerBlockStale !== true &&
                goal.blockedReason?.code === 'owner-action-required') {
                return {
                    record: withDefined(record, {
                        state: 'WAITING_USER',
                        blocker: { ...previous.blocker, revision: goal.revision },
                        nextAction: undefined,
                        nextDueAt: undefined,
                        lastDecision: {
                            at: now,
                            code: 'waiting-user',
                            reason: 'validated owner-only dependency remains',
                        },
                    }),
                    changed: true,
                    ...(cancelAttempt ? { cancelAttempt: true } : {}),
                };
            }
            const reconciled = reconcileBlockedGoal(record, goal, event, options, true, options.ownerBlockStale !== true && previous.objective === goal.objective);
            return {
                ...reconciled,
                ...(cancelAttempt ? { cancelAttempt: true, technicalCancel: true } : {}),
            };
        }
        if (goal.phase === 'paused') {
            return {
                record: withDefined(record, {
                    state: 'PAUSED',
                    pausedAt: now,
                    ...(previous.objective === goal.objective && previous.blocker !== undefined
                        ? { blocker: { ...previous.blocker, revision: goal.revision } }
                        : {}),
                    ...(previous.objective === goal.objective && previous.outstandingDependency !== undefined
                        ? {
                            outstandingDependency: {
                                ...previous.outstandingDependency,
                                revision: goal.revision,
                            },
                        }
                        : {}),
                    nextAction: undefined,
                    nextDueAt: undefined,
                    lastDecision: { at: now, code: 'paused', reason: 'owner paused the goal' },
                }),
                changed: true,
                goalAction: undefined,
                ...(cancelAttempt ? { cancelAttempt: true, technicalCancel: true } : {}),
            };
        }
        if (goal.phase === 'complete') {
            return {
                record: withDefined(record, {
                    state: 'COMPLETED',
                    completedAt: now,
                    nextAction: undefined,
                    nextDueAt: undefined,
                    lastDecision: { at: now, code: 'completed', reason: 'goal is complete' },
                }),
                changed: true,
                ...(cancelAttempt ? { cancelAttempt: true, technicalCancel: true } : {}),
            };
        }
        // Active revision. Only an explicit owner resume lifts an owner pause.
        if (previous.state === 'WAITING_USER' &&
            previous.blocker !== undefined &&
            previous.objective === goal.objective &&
            options.ownerBlockStale !== true &&
            !(event.kind === 'worker-event' && event.independentWork === true)) {
            if (options.ownerResumePending === true) {
                return {
                    record: withDefined(record, {
                        state: 'WAITING_USER',
                        blocker: { ...previous.blocker, revision: goal.revision },
                        nextAction: undefined,
                        nextDueAt: undefined,
                        lastDecision: {
                            at: now,
                            code: 'owner-resume-pending',
                            reason: 'explicit owner resume is still in progress while the validated dependency remains',
                        },
                    }),
                    changed: true,
                    reason: 'owner resume command is not confirmed yet; unresolved dependency is preserved',
                };
            }
            if (options.blockerResolved !== true) {
                const waiting = withDefined(record, {
                    state: 'WAITING_USER',
                    blocker: { ...previous.blocker, revision: goal.revision },
                    nextAction: undefined,
                    nextDueAt: undefined,
                    lastDecision: {
                        at: now,
                        code: 'dependency-unresolved',
                        reason: 'owner resume re-evaluated the validated dependency; it remains unresolved',
                    },
                });
                return {
                    record: waiting,
                    changed: true,
                    goalAction: {
                        kind: 'block',
                        code: 'owner-action-required',
                        message: blockerMessage({ ...previous.blocker, revision: goal.revision }),
                    },
                };
            }
        }
        if (previous.state === 'PAUSED' &&
            goal.phase === 'active' &&
            options.ownerResumePending === true) {
            return {
                record: withDefined(record, {
                    state: 'PAUSED',
                    pausedAt: previous.pausedAt ?? now,
                    blocker: previous.blocker === undefined
                        ? undefined
                        : { ...previous.blocker, revision: goal.revision },
                    outstandingDependency: previous.outstandingDependency === undefined
                        ? undefined
                        : { ...previous.outstandingDependency, revision: goal.revision },
                    nextAction: undefined,
                    nextDueAt: undefined,
                    lastDecision: {
                        at: now,
                        code: 'owner-resume-pending',
                        reason: 'explicit owner resume command is not confirmed yet',
                    },
                }),
                changed: true,
                reason: 'explicit owner resume command is still in progress',
            };
        }
        if (previous.state === 'PAUSED' &&
            event.kind !== 'owner-resume' &&
            options.ownerResumeConfirmed !== true) {
            return {
                record: withDefined(record, {
                    state: 'PAUSED',
                    pausedAt: previous.pausedAt ?? now,
                    nextAction: undefined,
                    nextDueAt: undefined,
                    lastDecision: {
                        at: now,
                        code: 'paused',
                        reason: 'explicit owner pause survives until owner resume',
                    },
                }),
                changed: true,
                goalAction: { kind: 'pause' },
                ...(cancelAttempt ? { cancelAttempt: true, technicalCancel: true } : {}),
            };
        }
        if (previous.state === 'WAITING_USER' &&
            previous.blocker !== undefined &&
            previous.objective === goal.objective &&
            options.ownerBlockStale !== true &&
            event.kind === 'worker-event' &&
            event.independentWork === true) {
            const dependency = { ...previous.blocker, revision: goal.revision };
            const workAction = event.independentWorkAction?.trim() ||
                event.detail?.trim() ||
                event.evidence?.join('; ') ||
                'take the next executable step';
            return {
                record: withDefined(record, {
                    state: 'READY',
                    blocker: undefined,
                    outstandingDependency: dependency,
                    pendingWorkerEvidence: undefined,
                    nextDueAt: now,
                    nextAction: `Continue the confirmed independent work: ${workAction}. Do not perform the protected dependent action (${dependency.category}: ${dependency.action}) until the owner resolves it.`,
                    lastDecision: {
                        at: now,
                        code: 'independent-work-available',
                        reason: 'new worker evidence shows executable independent work while the dependency remains',
                    },
                }),
                changed: true,
                ...(cancelAttempt ? { cancelAttempt: true, technicalCancel: true } : {}),
            };
        }
        const previousDependency = previous.blocker ?? previous.outstandingDependency;
        if (previousDependency !== undefined &&
            goal.phase === 'active' &&
            previous.objective === goal.objective &&
            options.ownerResumePending !== true &&
            (event.kind === 'owner-resume' || options.ownerResumeConfirmed === true) &&
            options.blockerResolved !== true) {
            const blocker = { ...previousDependency, revision: goal.revision };
            return {
                record: withDefined(record, {
                    state: 'WAITING_USER',
                    blocker,
                    outstandingDependency: undefined,
                    nextAction: undefined,
                    nextDueAt: undefined,
                    lastDecision: {
                        at: now,
                        code: 'dependency-unresolved',
                        reason: 'confirmed owner resume preserved the still-unresolved validated dependency',
                    },
                }),
                changed: true,
                goalAction: {
                    kind: 'block',
                    code: 'owner-action-required',
                    message: blockerMessage(blocker),
                },
                ...(cancelAttempt ? { cancelAttempt: true, technicalCancel: true } : {}),
            };
        }
        if (previous.state === 'WAITING_USER' &&
            previous.blocker !== undefined &&
            event.kind === 'owner-resume') {
            const resolved = options.blockerResolved === true;
            if (!resolved) {
                return {
                    record: withDefined(record, {
                        state: 'WAITING_USER',
                        blocker: { ...previous.blocker, revision: goal.revision },
                        nextAction: undefined,
                        nextDueAt: undefined,
                        lastDecision: {
                            at: now,
                            code: 'dependency-unresolved',
                            reason: 'owner resume re-evaluated the validated dependency; it remains unresolved',
                        },
                    }),
                    changed: true,
                    goalAction: {
                        kind: 'block',
                        code: 'owner-action-required',
                        message: blockerMessage({ ...previous.blocker, revision: goal.revision }),
                    },
                };
            }
            record = withDefined(record, { state: 'READY', nextDueAt: now });
            return {
                record,
                changed: true,
                ...(cancelAttempt ? { cancelAttempt: true, technicalCancel: true } : {}),
            };
        }
        return {
            record: previous.objective === goal.objective &&
                previous.outstandingDependency !== undefined &&
                record.outstandingDependency === undefined
                ? withDefined(record, {
                    outstandingDependency: {
                        ...previous.outstandingDependency,
                        revision: goal.revision,
                    },
                })
                : record,
            changed: true,
            ...(cancelAttempt ? { cancelAttempt: true, technicalCancel: true } : {}),
        };
    }
    // Same revision: project authoritative owner controls and phases.
    if (goal.phase === 'paused') {
        if (previous.state === 'PAUSED')
            return { record: previous, changed: false };
        return {
            record: withDefined(previous, {
                state: 'PAUSED',
                attempt: undefined,
                nextDueAt: undefined,
                nextAction: undefined,
                pausedAt: previous.pausedAt ?? now,
                lastDecision: { at: now, code: 'paused', reason: 'owner paused the goal' },
            }),
            changed: true,
            cancelAttempt: true,
        };
    }
    if (goal.phase === 'complete') {
        if (previous.state === 'COMPLETED')
            return { record: previous, changed: false };
        return {
            record: withDefined(previous, {
                state: 'COMPLETED',
                attempt: undefined,
                blocker: undefined,
                nextDueAt: undefined,
                nextAction: undefined,
                completedAt: now,
                lastDecision: { at: now, code: 'completed', reason: 'goal is complete' },
            }),
            changed: true,
            cancelAttempt: true,
        };
    }
    if (goal.phase === 'blocked') {
        if (previous.state === 'WAITING_USER' &&
            previous.blocker !== undefined &&
            previous.blocker.revision === goal.revision &&
            goal.blockedReason?.code === 'owner-action-required' &&
            options.ownerBlockStale !== true &&
            previous.objective === goal.objective) {
            return { record: previous, changed: false };
        }
        return reconcileBlockedGoal(previous, goal, event, options, false, options.ownerBlockStale !== true);
    }
    // goal.phase === 'active'
    if (previous.state === 'WAITING_USER' &&
        previous.blocker !== undefined &&
        options.blockerResolved !== true &&
        options.ownerResumePending !== true &&
        previous.objective === goal.objective &&
        options.ownerBlockStale !== true &&
        event.kind !== 'dependency-cleared' &&
        !(event.kind === 'worker-event' && event.independentWork === true)) {
        return {
            record: previous,
            changed: false,
            goalAction: {
                kind: 'block',
                code: 'owner-action-required',
                message: blockerMessage(previous.blocker),
            },
            reason: 'owner resume did not resolve the validated dependency',
        };
    }
    if (previous.state === 'COMPLETED') {
        const stored = previous.verification;
        if (stored !== undefined &&
            stored.proposalRevision === goal.revision &&
            stored.evidence.length > 0 &&
            previous.outstandingDependency === undefined &&
            previous.blocker === undefined) {
            return {
                record: withDefined(previous, {
                    state: 'READY',
                    nextDueAt: now,
                    completedAt: undefined,
                    verification: { ...stored, result: undefined },
                    nextAction: 'Re-verify stored completion evidence against the current revision.',
                    lastDecision: {
                        at: now,
                        code: 'reverify-completion',
                        reason: 'persisted completion evidence requires fresh independent verification',
                    },
                }),
                changed: true,
                verify: true,
            };
        }
        return {
            record: withDefined(previous, {
                state: 'READY',
                verification: undefined,
                nextDueAt: now,
                completedAt: undefined,
                nextAction: 'Re-evaluate the current objective after the contradictory completion state.',
                lastDecision: {
                    at: now,
                    code: 'recovered-contradictory-state',
                    reason: 'persisted completion contradicted the authoritative active goal',
                },
            }),
            changed: true,
        };
    }
    if (previous.state === 'PAUSED') {
        const resumeConfirmed = event.kind === 'owner-resume' || options.ownerResumeConfirmed === true;
        if (resumeConfirmed) {
            const resolved = options.blockerResolved === true;
            const dependency = previous.blocker ?? previous.outstandingDependency;
            if (dependency !== undefined && previous.objective === goal.objective && !resolved) {
                const blocker = { ...dependency, revision: goal.revision };
                return {
                    record: withDefined(previous, {
                        state: 'WAITING_USER',
                        blocker,
                        outstandingDependency: undefined,
                        nextDueAt: undefined,
                        nextAction: undefined,
                        lastDecision: {
                            at: now,
                            code: 'dependency-unresolved',
                            reason: 'owner resume re-evaluated the validated dependency; it remains unresolved',
                        },
                    }),
                    changed: true,
                    goalAction: {
                        kind: 'block',
                        code: 'owner-action-required',
                        message: blockerMessage(blocker),
                    },
                };
            }
            return {
                record: withDefined(previous, {
                    state: 'READY',
                    nextDueAt: now,
                    blocker: undefined,
                    outstandingDependency: undefined,
                    nextAction: 'Evaluate the current objective, constraints, and dependencies after explicit owner resume.',
                    lastDecision: {
                        at: now,
                        code: 'owner-resumed',
                        reason: 'explicit owner resume cleared the pause',
                    },
                }),
                changed: true,
                verify: previous.verification !== undefined && previous.verification.result === undefined,
            };
        }
        return {
            record: previous,
            changed: false,
            goalAction: { kind: 'pause' },
            reason: 'explicit owner pause must be persisted in the Goal Service',
        };
    }
    if (previous.state === 'RUNNING' && previous.attempt === undefined) {
        return {
            record: withDefined(previous, { state: 'READY', nextDueAt: now }),
            changed: true,
        };
    }
    return { record: previous, changed: false };
}
function blockerMessage(blocker) {
    const detail = blocker.evidence.length > 0 ? ` Evidence: ${blocker.evidence.join('; ')}.` : '';
    return `Owner action required (${blocker.category}): ${blocker.action}. ${blocker.ownerOnlyReason}.${detail}\n[goal-controller-blocker:v1]${JSON.stringify(blocker)}`;
}
const BLOCKER_MARKER = '\n[goal-controller-blocker:v1]';
/** Rebuild a validated owner dependency recorded by the Goal Service after a lost record. */
export function restoreOwnerBlocker(goal, now, validatedAt = goal.updatedAt ?? now) {
    const message = goal.blockedReason?.message?.trim() ?? '';
    const validated = validTimestamp(validatedAt) ? validatedAt : now;
    const markerAt = message.lastIndexOf(BLOCKER_MARKER);
    if (markerAt >= 0) {
        try {
            const parsed = JSON.parse(message.slice(markerAt + BLOCKER_MARKER.length));
            if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
                const entry = parsed;
                if (typeof entry.category === 'string' &&
                    BLOCKER_CATEGORIES.includes(entry.category) &&
                    nonEmptyString(entry.action) &&
                    nonEmptyString(entry.ownerOnlyReason) &&
                    nonEmptyStringArray(entry.alternativesChecked) &&
                    nonEmptyStringArray(entry.dependentWork) &&
                    nonEmptyStringArray(entry.evidence)) {
                    return {
                        category: entry.category,
                        action: entry.action,
                        ownerOnlyReason: entry.ownerOnlyReason,
                        alternativesChecked: entry.alternativesChecked,
                        dependentWork: entry.dependentWork,
                        evidence: entry.evidence,
                        validatedAt: validTimestamp(entry.validatedAt) ? entry.validatedAt : validated,
                        revision: goal.revision,
                    };
                }
            }
        }
        catch {
            // Fall back to the human-readable form only for legacy records without a valid marker.
        }
    }
    let category = 'authority';
    let action = message || 'Owner action recorded by the Goal Service';
    let ownerOnlyReason = 'The Goal Service records a confirmed owner-only dependency';
    let evidence = [message || 'owner-action-required'];
    const match = /^Owner action required \(([^)]+)\):\s*([\s\S]+)$/u.exec(message);
    if (match !== null && BLOCKER_CATEGORIES.includes(match[1] ?? '')) {
        category = (match[1] ?? 'authority');
        let body = (match[2] ?? '').trim();
        const evidenceAt = body.lastIndexOf(' Evidence: ');
        if (evidenceAt >= 0) {
            const rawEvidence = body.slice(evidenceAt + ' Evidence: '.length).replace(/\.$/u, '');
            const items = rawEvidence
                .split(';')
                .map((entry) => entry.trim())
                .filter((entry) => entry.length > 0);
            if (items.length > 0)
                evidence = items;
            body = body.slice(0, evidenceAt).trim();
        }
        // Legacy human-readable text is ambiguous when an action itself contains
        // sentence punctuation. Preserve it verbatim and require independent
        // confirmation instead of confirming a truncated action.
        action = body.replace(/\.$/u, '').trim() || action;
        ownerOnlyReason =
            'Legacy Goal Service record requires independent confirmation of the full action';
    }
    return {
        category,
        action,
        ownerOnlyReason,
        alternativesChecked: ['confirmed owner-action-required history in the Goal Service'],
        dependentWork: ['All remaining work blocked by the recorded owner action'],
        evidence,
        validatedAt: validated,
        revision: goal.revision,
    };
}
function reconcileBlockedGoal(record, goal, _event, options, revisionChanged, allowOwnerBlock = true) {
    const now = options.now;
    if (allowOwnerBlock && goal.blockedReason?.code === 'owner-action-required') {
        const current = record.blocker !== undefined &&
            (record.blocker.revision === goal.revision || record.blocker.revision === record.revision)
            ? record.blocker
            : restoreOwnerBlocker(goal, now, record.blocker?.validatedAt);
        const blocker = { ...current, revision: goal.revision };
        const alreadyWaiting = record.state === 'WAITING_USER' &&
            record.revision === goal.revision &&
            record.blocker !== undefined &&
            record.blocker.revision === goal.revision;
        return {
            record: alreadyWaiting
                ? record
                : withDefined(record, {
                    revision: goal.revision,
                    state: 'WAITING_USER',
                    blocker,
                    attempt: undefined,
                    verification: undefined,
                    nextDueAt: undefined,
                    nextAction: undefined,
                    lastDecision: {
                        at: now,
                        code: 'waiting-user',
                        reason: 'confirmed owner-only dependency restored from the Goal Service',
                    },
                }),
            changed: !alreadyWaiting,
        };
    }
    const blocker = record.blocker;
    const validatedControllerBlock = allowOwnerBlock &&
        options.ownerBlockStale !== true &&
        goal.blockedReason?.code === 'owner-action-required' &&
        blocker !== undefined &&
        (blocker.revision === goal.revision || blocker.revision === record.revision);
    if (validatedControllerBlock) {
        return {
            record: withDefined(record, {
                revision: goal.revision,
                state: 'WAITING_USER',
                blocker: { ...blocker, revision: goal.revision },
                attempt: undefined,
                verification: undefined,
                nextDueAt: undefined,
                nextAction: undefined,
            }),
            changed: revisionChanged || record.revision !== goal.revision,
        };
    }
    if (!revisionChanged && record.state === 'RETRY_WAIT' && (record.nextDueAt ?? 0) > now) {
        return { record, changed: false };
    }
    if (options.historyUnavailable === true) {
        const due = now + (options.reconcileIntervalMs ?? DEFAULT_RECONCILE_INTERVAL_MS);
        return {
            record: withDefined(record, {
                revision: goal.revision,
                state: 'RETRY_WAIT',
                nextDueAt: due,
                nextAction: 'Session history is temporarily unavailable; defer the blocked-goal ceiling decision and resume until journal limits can be verified.',
                lastDecision: {
                    at: now,
                    code: 'history-unavailable',
                    reason: 'blocked goal technical decision deferred until session history is readable',
                },
            }),
            changed: true,
        };
    }
    // A legacy technical block, model self-report, or exhausted old counter has no
    // independent continuation authority. Re-evaluate within current owner limits.
    const limit = options.explicitRoundLimit ?? record.explicitRoundLimit;
    if (limit !== undefined && goal.roundsStarted >= limit) {
        const ownerBlocker = {
            category: 'authority',
            action: `Increase the goal round limit above ${limit} or narrow the objective`,
            ownerOnlyReason: 'The explicit owner round limit is binding and is never extended automatically',
            alternativesChecked: ['authorized work within the current round limit'],
            dependentWork: ['All remaining goal work beyond the explicit owner round limit'],
            evidence: [`roundsStarted=${goal.roundsStarted}; explicit owner limit=${limit}`],
            validatedAt: now,
            revision: goal.revision,
        };
        const next = withDefined(record, {
            revision: goal.revision,
            state: 'WAITING_USER',
            attempt: undefined,
            blocker: ownerBlocker,
            nextDueAt: undefined,
            nextAction: undefined,
            lastDecision: {
                at: now,
                code: 'owner-limit-reached',
                reason: 'explicit owner round limit is binding',
            },
        });
        return {
            record: next,
            changed: true,
            goalAction: goal.phase === 'active'
                ? {
                    kind: 'block',
                    code: 'owner-action-required',
                    message: blockerMessage(ownerBlocker),
                }
                : undefined,
        };
    }
    if (goal.roundsStarted >= goal.maxGoalRounds && limit === undefined) {
        const increment = options.roundCeilingIncrement ?? DEFAULT_ROUND_CEILING_INCREMENT;
        return {
            record: withDefined(record, {
                revision: goal.revision,
                state: 'READY',
                blocker: undefined,
                nextDueAt: now,
                nextAction: 'Raise the technical round ceiling within existing authority and continue the accepted objective.',
                lastDecision: {
                    at: now,
                    code: 'legacy-technical-block',
                    reason: 'legacy block has no independent authority; re-evaluated under controller limits',
                },
            }),
            changed: true,
            goalAction: { kind: 'edit-cap', maxGoalRounds: goal.maxGoalRounds + increment },
        };
    }
    return {
        record: withDefined(record, {
            revision: goal.revision,
            state: 'READY',
            blocker: undefined,
            nextDueAt: now,
            nextAction: `Re-evaluate the current objective after the legacy hold and continue authorized work at revision ${goal.revision}.`,
            lastDecision: {
                at: now,
                code: 'legacy-technical-block',
                reason: 'legacy hold has no independent continuation authority',
            },
        }),
        changed: true,
        goalAction: { kind: 'resume' },
    };
}
function refMatches(event, goal, record) {
    if (event.goalId !== undefined && event.goalId !== goal.id)
        return false;
    if (event.revision !== undefined && event.revision !== goal.revision)
        return false;
    if (event.attemptId !== undefined && record?.attempt?.id !== event.attemptId)
        return false;
    return true;
}
function dependencyProofMatches(event, goal, record) {
    if (event.goalId !== goal.id || event.revision !== goal.revision)
        return false;
    if (event.dependency === undefined || record.blocker === undefined)
        return false;
    if (record.blocker.revision !== goal.revision)
        return false;
    if (typeof event.dependency.action !== 'string')
        return false;
    return (event.dependency.category === record.blocker.category &&
        event.dependency.action.trim() === record.blocker.action);
}
function claimAttempt(record, goal, now, options) {
    if (record.attempt !== undefined)
        return { record, start: false };
    if (record.verification !== undefined && record.verification.result === undefined) {
        return { record, start: false };
    }
    if (record.blocker !== undefined)
        return { record, start: false };
    if (goal.phase !== 'active')
        return { record, start: false };
    const activeExplicitLimit = options.explicitRoundLimit ?? record.explicitRoundLimit;
    if (activeExplicitLimit !== undefined && goal.roundsStarted >= activeExplicitLimit) {
        return { record, start: false, reason: 'explicit owner round limit reached' };
    }
    if (goal.roundsStarted >= goal.maxGoalRounds)
        return { record, start: false };
    const nextId = options.nextId ?? (() => `attempt-${now}-${record.retryCount}`);
    const attempt = {
        id: nextId(),
        messageId: nextId(),
        goalId: goal.id,
        revision: goal.revision,
        round: goal.roundsStarted + 1,
        claimedAt: now,
        leaseExpiresAt: now + (options.leaseMs ?? DEFAULT_LEASE_MS),
        status: 'queued',
    };
    const next = withDefined(record, {
        state: 'RUNNING',
        attempt,
        nextDueAt: undefined,
        lastDecision: {
            at: now,
            code: 'attempt-claimed',
            reason: `attempt ${attempt.id} claimed for goal round ${attempt.round}`,
        },
    });
    return { record: next, start: true, reason: 'attempt claimed' };
}
export function decide(input) {
    const { goal, previous, event, options } = input;
    const now = options.now;
    // 1. Owner controls and revision first.
    if (event.kind === 'owner-clear' || goal === undefined) {
        if (event.kind === 'owner-clear' &&
            goal !== undefined &&
            previous !== undefined &&
            (event.goalId !== undefined ? event.goalId !== goal.id : previous.goalId !== goal.id)) {
            return {
                record: previous,
                changed: false,
                startAttempt: false,
                reason: 'stale clear for another goal ignored',
            };
        }
        return {
            ...(previous === undefined ? {} : { record: undefined }),
            changed: previous !== undefined,
            startAttempt: false,
            cancelAttempt: true,
            reason: event.kind === 'owner-clear' ? 'goal cleared by owner' : 'no current goal',
        };
    }
    if (options.historyUnavailable === true &&
        previous !== undefined &&
        previous.goalId === goal.id &&
        previous.revision !== goal.revision) {
        const due = now + (options.reconcileIntervalMs ?? DEFAULT_RECONCILE_INTERVAL_MS);
        const record = previous.state === 'PAUSED' ||
            previous.state === 'WAITING_USER' ||
            previous.state === 'COMPLETED' ||
            previous.attempt !== undefined
            ? previous
            : withDefined(previous, {
                state: 'RETRY_WAIT',
                nextDueAt: due,
                lastDecision: {
                    at: now,
                    code: 'history-unavailable',
                    reason: 'session history is unavailable during a revision change; prior revision and dependency preserved',
                },
            });
        return {
            record,
            changed: record !== previous,
            startAttempt: false,
            scheduleAt: due,
            reason: 'session history unavailable during revision change',
        };
    }
    const reconciled = reconcileGoalState(previous, goal, event, options);
    let record = reconciled.record;
    let changed = reconciled.changed;
    let goalAction = reconciled.goalAction;
    let verify = reconciled.verify;
    if (previous !== undefined && !refMatches(event, goal, previous)) {
        return {
            record: previous,
            changed: false,
            startAttempt: false,
            reason: 'stale notification ignored',
        };
    }
    // Owner Stop/pause and explicit pause projection.
    if (event.kind === 'owner-stop' || event.kind === 'owner-pause') {
        if (record.state === 'PAUSED' &&
            ((event.kind === 'owner-stop' && record.stoppedAt !== undefined) ||
                (event.kind === 'owner-pause' && record.pausedAt !== undefined))) {
            return {
                record,
                changed: false,
                startAttempt: false,
                ...(goal.phase === 'paused' ? {} : { goalAction: { kind: 'pause' } }),
                reason: 'owner pause was already recorded',
            };
        }
        const paused = withDefined(record, {
            state: 'PAUSED',
            attempt: undefined,
            verification: undefined,
            nextDueAt: undefined,
            nextAction: undefined,
            pausedAt: record.pausedAt ?? now,
            ...(event.kind === 'owner-stop' ? { stoppedAt: record.stoppedAt ?? now } : {}),
            lastDecision: {
                at: now,
                code: event.kind === 'owner-stop' ? 'owner-stop' : 'owner-pause',
                reason: event.kind === 'owner-stop' ? 'owner stopped goal execution' : 'owner paused the goal',
            },
        });
        return {
            record: paused,
            changed: true,
            startAttempt: false,
            cancelAttempt: true,
            goalAction: goal.phase === 'paused' ? undefined : { kind: 'pause' },
            reason: event.kind === 'owner-stop' ? 'durable owner Stop' : 'durable owner pause',
        };
    }
    if (options.ownerResumePending === true) {
        return {
            record,
            changed,
            startAttempt: false,
            reason: 'explicit owner resume command is still in progress; no work admitted',
        };
    }
    if (record.state === 'PAUSED' &&
        event.kind !== 'owner-resume' &&
        options.ownerResumeConfirmed !== true &&
        goalAction === undefined) {
        return {
            record,
            changed,
            startAttempt: false,
            reason: 'goal is paused until explicit owner resume',
        };
    }
    if (goalAction?.kind === 'pause') {
        return {
            record,
            changed: changed || true,
            startAttempt: false,
            goalAction,
            reason: 'persist explicit owner pause',
        };
    }
    // 2. Stale results are ignored (also handled above before mutation).
    if (!refMatches(event, goal, record)) {
        return {
            record: previous ?? record,
            changed: false,
            startAttempt: false,
            reason: 'stale notification ignored',
        };
    }
    if (record.pendingBlockerCheck !== undefined &&
        record.attempt === undefined &&
        event.kind !== 'blocker-proposal') {
        const dueAt = record.pendingBlockerCheck.nextDueAt;
        record = withDefined(record, {
            state: record.state === 'PAUSED' ? 'PAUSED' : 'RETRY_WAIT',
            nextDueAt: Math.max(dueAt, now),
            nextAction: 'Retry independent blocker validation before admitting further work.',
            lastDecision: {
                at: now,
                code: 'blocker-check-retry',
                reason: 'blocker validation retry is pending',
            },
        });
        return {
            record,
            changed: true,
            startAttempt: false,
            scheduleAt: Math.max(dueAt, now),
            reason: 'blocker validation retry is pending',
        };
    }
    if (options.explicitRoundLimit !== undefined &&
        record.explicitRoundLimit !== options.explicitRoundLimit) {
        record = withDefined(record, { explicitRoundLimit: options.explicitRoundLimit });
        changed = true;
    }
    if (goalAction !== undefined) {
        return {
            record,
            changed: true,
            startAttempt: false,
            goalAction,
            reason: 'project the reconciled goal transition before admitting work',
        };
    }
    if (options.blockerResolved === true &&
        record.outstandingDependency !== undefined &&
        record.outstandingDependency.revision === goal.revision) {
        record = withDefined(record, {
            outstandingDependency: undefined,
            lastDecision: {
                at: now,
                code: 'dependency-cleared',
                reason: 'independently confirmed resolution cleared the outstanding dependency',
            },
        });
        changed = true;
    }
    if (event.kind === 'effect-verified') {
        const existing = record.uncertainEffects;
        if (existing !== undefined && existing.length > 0) {
            const remaining = [];
            for (const raw of existing) {
                const effect = normalizeUncertainEffect(raw);
                if (effect === undefined)
                    continue;
                if (effectMatchesVerifiedResource(effect, event.resource))
                    continue;
                remaining.push(effect);
            }
            if (remaining.length !== existing.length) {
                record = withDefined(record, {
                    uncertainEffects: remaining.length === 0 ? undefined : remaining,
                    lastDecision: {
                        at: now,
                        code: 'effect-verified',
                        reason: `verified result cleared uncertainty for ${event.resource ?? 'resource'}`,
                    },
                });
                changed = true;
            }
        }
        if (record.attempt !== undefined) {
            return {
                record,
                changed,
                startAttempt: false,
                reason: 'effect verification recorded while attempt is live',
            };
        }
    }
    if (record.state === 'WAITING_USER' && record.blocker === undefined) {
        record = withDefined(record, {
            state: goal.phase === 'active' ? 'READY' : record.state,
            nextDueAt: goal.phase === 'active' ? now : record.nextDueAt,
            nextAction: goal.phase === 'active'
                ? 'Re-evaluate the current objective after discarding an invalid waiting record.'
                : record.nextAction,
            lastDecision: {
                at: now,
                code: 'recovered-invalid-wait',
                reason: 'waiting state without a validated blocker was reconstructed',
            },
        });
        changed = true;
    }
    if (record.verification !== undefined && record.verification.proposalId === undefined) {
        record = withDefined(record, {
            verification: {
                ...record.verification,
                proposalId: options.nextId?.() ?? `proposal-${record.revision}-${now}`,
            },
        });
        changed = true;
    }
    // 3. Explicit completion and verified completion.
    if (event.kind === 'completion-proposal') {
        if (record.state === 'WAITING_USER' ||
            record.state === 'PAUSED' ||
            record.state === 'COMPLETED' ||
            record.blocker !== undefined ||
            record.outstandingDependency !== undefined) {
            return {
                record,
                changed: false,
                startAttempt: false,
                reason: 'completion proposal deferred while the goal is controlled or an owner dependency is unresolved',
            };
        }
        if (goal.phase === 'complete') {
            return { record, changed, startAttempt: false, reason: 'goal is already complete' };
        }
        if (record.verification !== undefined && record.verification.result === undefined) {
            const prior = record.verification;
            const evidence = [...prior.evidence];
            for (const entry of event.evidence) {
                const index = evidence.findIndex((existing) => existing.criterion === entry.criterion &&
                    existing.kind === entry.kind &&
                    existing.ref === entry.ref &&
                    existing.evidence === entry.evidence);
                if (index >= 0)
                    evidence[index] = entry;
                else
                    evidence.push(entry);
            }
            const source = prior.source === 'checkpoint' && event.source !== 'checkpoint' ? event.source : prior.source;
            record = withDefined(record, {
                verification: {
                    ...prior,
                    proposalId: options.nextId?.() ?? `proposal-${goal.revision}-${now}`,
                    source,
                    evidence,
                    requestedAt: now,
                    attempt: 1,
                },
                lastDecision: {
                    at: now,
                    code: 'completion-proposed',
                    reason: `completion evidence updated via ${event.source}; verification required`,
                },
            });
            changed = true;
            if (record.attempt === undefined) {
                record = withDefined(record, {
                    state: 'READY',
                    nextDueAt: now,
                    nextAction: 'Verify the completion proposal against the accepted criteria for the current revision.',
                });
                verify = true;
            }
            return {
                record,
                changed,
                startAttempt: false,
                ...(verify ? { verify: true } : {}),
                reason: 'completion evidence updated; verification requested',
            };
        }
        const evidence = [
            ...(record.verification?.proposalRevision === goal.revision
                ? record.verification.evidence
                : []),
        ];
        for (const entry of event.evidence) {
            const index = evidence.findIndex((existing) => existing.criterion === entry.criterion &&
                existing.kind === entry.kind &&
                existing.ref === entry.ref &&
                existing.evidence === entry.evidence);
            if (index >= 0)
                evidence[index] = entry;
            else
                evidence.push(entry);
        }
        const verification = {
            proposalId: options.nextId?.() ?? `proposal-${goal.revision}-${now}`,
            proposalRevision: goal.revision,
            source: event.source,
            evidence,
            requestedAt: now,
            attempt: 1,
        };
        record = withDefined(record, {
            verification,
            lastDecision: {
                at: now,
                code: 'completion-proposed',
                reason: `completion proposed via ${event.source}; verification required`,
            },
        });
        changed = true;
        if (record.attempt === undefined) {
            record = withDefined(record, {
                state: 'READY',
                nextDueAt: now,
                nextAction: 'Verify the completion proposal against the accepted criteria for the current revision.',
            });
            verify = true;
        }
        return {
            record,
            changed,
            startAttempt: false,
            verify,
            reason: 'completion verification requested',
        };
    }
    if (event.kind === 'verification-result') {
        if (goal.phase !== 'active' ||
            record.state === 'WAITING_USER' ||
            record.state === 'PAUSED' ||
            record.state === 'COMPLETED' ||
            record.blocker !== undefined ||
            record.outstandingDependency !== undefined) {
            return {
                record,
                changed: false,
                startAttempt: false,
                reason: 'verification result ignored while the goal is controlled or an owner dependency is unresolved',
            };
        }
        if (event.proposalRevision !== goal.revision ||
            record.verification === undefined ||
            event.goalId !== goal.id ||
            event.proposalId === undefined ||
            record.verification.proposalId === undefined ||
            event.proposalId !== record.verification.proposalId) {
            return { record, changed, startAttempt: false, reason: 'stale verification result ignored' };
        }
        const normalized = normalizeVerificationResult(event.result);
        const result = normalized ?? {
            verified: false,
            malformed: true,
            missing: ['malformed verification output'],
        };
        if (result.unavailable === true || result.malformed === true) {
            const nextAttempt = record.verification.attempt + 1;
            const delay = retryDelayMs(nextAttempt - 1, options.retryDelaysMs, options.random);
            record = withDefined(record, {
                state: 'RETRY_WAIT',
                nextDueAt: now + delay,
                retryCount: record.retryCount + 1,
                nextAction: result.unavailable === true
                    ? 'Verification is unavailable or exhausted its quota; retry verification automatically when due. Do not accept completion or an owner-only blocker.'
                    : 'Verification returned malformed output; retry verification automatically when due. Do not accept completion or an owner-only blocker.',
                verification: { ...record.verification, attempt: nextAttempt, result },
                lastDecision: {
                    at: now,
                    code: 'verification-retry',
                    reason: result.unavailable === true ? 'verifier unavailable' : 'malformed verification result',
                },
            });
            return { record, changed: true, startAttempt: false, reason: 'verification retry scheduled' };
        }
        const scopeChanges = new Set((result.scopeChanges ?? []).map((entry) => entry.trim()).filter((entry) => entry.length > 0));
        const correctiveMissing = (result.missing ?? []).filter((entry) => !scopeChanges.has(entry.trim()));
        if (result.verified === true && correctiveMissing.length === 0) {
            // Optional improvements and scope changes never alter the accepted criteria.
            record = withDefined(record, {
                state: 'COMPLETED',
                attempt: undefined,
                blocker: undefined,
                outstandingDependency: undefined,
                nextDueAt: undefined,
                nextAction: undefined,
                completedAt: now,
                retryCount: 0,
                verification: { ...record.verification, result },
                lastDecision: {
                    at: now,
                    code: 'verified-complete',
                    reason: 'current evidence satisfies every accepted criterion',
                },
            });
            return {
                record,
                changed: true,
                startAttempt: false,
                goalAction: goal.phase === 'active' ? { kind: 'complete' } : undefined,
                reason: 'objective verified complete',
            };
        }
        const missing = correctiveMissing.length === 0
            ? ['completion evidence did not cover every accepted criterion']
            : correctiveMissing;
        let corrections = record.corrections;
        for (const gap of missing)
            corrections = boundedPush(corrections, `Unmet completion criterion: ${gap}`);
        record = withDefined(record, {
            state: 'READY',
            nextDueAt: now,
            verification: undefined,
            corrections,
            retryCount: 0,
            nextAction: `Completion rejected: close these missing criteria with current evidence before proposing completion again: ${missing.join('; ')}`,
            lastDecision: {
                at: now,
                code: 'completion-rejected',
                reason: 'completion proposal did not satisfy every accepted criterion',
                detail: missing.join('; '),
            },
        });
        changed = true;
        // Unmet criteria become immediate corrective work.
    }
    if (event.kind === 'blocker-proposal') {
        if (record.blocker !== undefined && record.state === 'WAITING_USER') {
            return {
                record,
                changed,
                startAttempt: false,
                reason: 'already waiting for a validated owner action',
            };
        }
        const parsed = parseBlockerProposal(event.raw);
        if (!parsed.ok) {
            record = withDefined(record, {
                pendingBlockerCheck: undefined,
                corrections: boundedPush(record.corrections, parsed.reason),
                nextAction: `Blocker rejected: ${parsed.reason}. Continue diagnosis and authorized work; submit a structured owner-only proposal with category, action, ownerOnlyReason, alternativesChecked, dependentWork, evidence, and independentWorkRemaining.`,
                lastDecision: { at: now, code: 'blocker-rejected', reason: parsed.reason },
            });
            changed = true;
            if (record.attempt === undefined)
                record = withDefined(record, { state: 'READY', nextDueAt: now });
            // Continue into the ordered readiness decision so diagnosis starts immediately.
        }
        else {
            const validation = validateBlockerProposal(parsed.proposal, goal, now, options.blockerCheck);
            if (!validation.ok) {
                const detail = validation.reason;
                if (validation.retryable === true) {
                    const nextAttempt = record.retryCount + 1;
                    const delay = retryDelayMs(nextAttempt - 1, options.retryDelaysMs, options.random);
                    const dueAt = now + delay;
                    if (record.attempt !== undefined) {
                        record = withDefined(record, {
                            retryCount: nextAttempt,
                            corrections: boundedPush(record.corrections, `Blocker validation unavailable: ${detail}`),
                            nextAction: validation.nextAction,
                            pendingBlockerCheck: { proposal: parsed.proposal, nextDueAt: dueAt },
                            lastDecision: { at: now, code: 'blocker-check-unavailable', reason: detail },
                        });
                        return {
                            record,
                            changed: true,
                            startAttempt: false,
                            reason: 'blocker validation unavailable; retry deferred while attempt is live',
                        };
                    }
                    record = withDefined(record, {
                        state: 'RETRY_WAIT',
                        nextDueAt: dueAt,
                        retryCount: nextAttempt,
                        pendingBlockerCheck: { proposal: parsed.proposal, nextDueAt: dueAt },
                        corrections: boundedPush(record.corrections, `Blocker validation unavailable: ${detail}`),
                        nextAction: validation.nextAction,
                        lastDecision: { at: now, code: 'blocker-check-unavailable', reason: detail },
                    });
                    return {
                        record,
                        changed: true,
                        startAttempt: false,
                        reason: 'blocker validation unavailable; retry scheduled',
                    };
                }
                record = withDefined(record, {
                    pendingBlockerCheck: undefined,
                    corrections: boundedPush(record.corrections, `Blocker rejected: ${detail}`),
                    nextAction: validation.nextAction,
                    lastDecision: { at: now, code: 'blocker-rejected', reason: detail },
                });
                changed = true;
                if (record.attempt === undefined) {
                    record = withDefined(record, { state: 'READY', nextDueAt: now });
                }
                // Continue into the ordered readiness decision so diagnosis starts immediately.
            }
            else {
                const blocker = validation.blocker;
                record = withDefined(record, {
                    state: 'WAITING_USER',
                    blocker,
                    verification: undefined,
                    outstandingDependency: undefined,
                    pendingBlockerCheck: undefined,
                    nextDueAt: undefined,
                    nextAction: undefined,
                    lastDecision: {
                        at: now,
                        code: 'waiting-user',
                        reason: `validated owner-only dependency: ${blocker.category}`,
                    },
                });
                changed = true;
                if (goal.phase === 'active') {
                    goalAction = {
                        kind: 'block',
                        code: 'owner-action-required',
                        message: blockerMessage(blocker),
                    };
                }
                return {
                    record,
                    changed,
                    startAttempt: false,
                    ...(goalAction === undefined ? {} : { goalAction }),
                    reason: 'validated owner-only dependency requires owner action',
                };
            }
        }
    }
    if (event.kind === 'dependency-cleared') {
        if (record.state !== 'WAITING_USER' || record.blocker === undefined) {
            return {
                record,
                changed,
                startAttempt: false,
                reason: 'no validated owner dependency to clear',
            };
        }
        const explicitlyBound = event.goalId !== undefined || event.revision !== undefined || event.dependency !== undefined;
        if (explicitlyBound && !dependencyProofMatches(event, goal, record)) {
            return {
                record,
                changed,
                startAttempt: false,
                reason: 'stale dependency resolution proof ignored',
            };
        }
        if (options.blockerResolved !== true) {
            if (options.blockerResolved === undefined) {
                return {
                    record,
                    changed,
                    startAttempt: false,
                    reason: 'unbound dependency notification requires authoritative re-check',
                };
            }
            record = withDefined(record, {
                lastDecision: {
                    at: now,
                    code: 'dependency-unresolved',
                    reason: 'dependency re-evaluated without verified resolution evidence; it remains unresolved',
                },
            });
            return { record, changed: true, startAttempt: false, reason: 'dependency remains unresolved' };
        }
        const evidence = event.evidence ?? [];
        for (const item of evidence)
            record = withDefined(record, { corrections: boundedPush(record.corrections, item) });
        record = withDefined(record, {
            state: 'READY',
            blocker: undefined,
            nextDueAt: now,
            nextAction: 'The owner-only dependency cleared; resume eligible work automatically and verify current evidence.',
            lastDecision: {
                at: now,
                code: 'dependency-cleared',
                reason: 'owner dependency resolved; automatic reevaluation resumed',
            },
        });
        changed = true;
        if (goal.phase === 'blocked') {
            return {
                record,
                changed: true,
                startAttempt: false,
                goalAction: { kind: 'resume' },
                reason: 'dependency cleared; resume goal phase',
            };
        }
    }
    if (event.kind === 'owner-resume' &&
        record.state === 'WAITING_USER' &&
        record.blocker !== undefined) {
        const resolved = options.blockerResolved === true;
        if (!resolved) {
            record = withDefined(record, {
                lastDecision: {
                    at: now,
                    code: 'dependency-unresolved',
                    reason: 'resume re-evaluated the validated dependency; it remains unresolved',
                },
            });
            changed = true;
            if (goal.phase === 'active') {
                const currentBlocker = record.blocker;
                if (currentBlocker === undefined) {
                    return {
                        record,
                        changed: true,
                        startAttempt: false,
                        reason: 'owner-only dependency remains unresolved',
                    };
                }
                return {
                    record,
                    changed: true,
                    startAttempt: false,
                    goalAction: {
                        kind: 'block',
                        code: 'owner-action-required',
                        message: blockerMessage(currentBlocker),
                    },
                    reason: 'owner-only dependency remains unresolved',
                };
            }
            return {
                record,
                changed: true,
                startAttempt: false,
                reason: 'owner-only dependency remains unresolved',
            };
        }
        record = withDefined(record, {
            state: 'READY',
            blocker: undefined,
            nextDueAt: now,
            nextAction: 'Explicit owner resume re-evaluated the dependency; continue eligible work automatically.',
            lastDecision: { at: now, code: 'owner-resumed', reason: 'owner resume cleared the pause' },
        });
        changed = true;
        if (goal.phase === 'blocked') {
            return {
                record,
                changed: true,
                startAttempt: false,
                goalAction: { kind: 'resume' },
                reason: 'owner resume while dependency resolved',
            };
        }
    }
    if (event.kind === 'owner-message' || event.kind === 'owner-input') {
        if (record.state === 'WAITING_USER') {
            const resolved = options.blockerResolved === true;
            if (resolved) {
                const explicitLimit = options.explicitRoundLimit ?? record.explicitRoundLimit;
                if (goal.phase === 'blocked' &&
                    explicitLimit !== undefined &&
                    goal.roundsStarted >= explicitLimit) {
                    return {
                        record: withDefined(record, {
                            state: 'WAITING_USER',
                            blocker: {
                                category: 'authority',
                                action: `Increase the goal round limit above ${explicitLimit} or narrow the objective`,
                                ownerOnlyReason: 'The explicit owner round limit is binding and is never extended automatically',
                                alternativesChecked: ['authorized work within the current round limit'],
                                dependentWork: ['All remaining goal work beyond the explicit owner round limit'],
                                evidence: [
                                    `roundsStarted=${goal.roundsStarted}; explicit owner limit=${explicitLimit}`,
                                ],
                                validatedAt: now,
                                revision: goal.revision,
                            },
                            nextDueAt: undefined,
                            nextAction: undefined,
                            lastDecision: {
                                at: now,
                                code: 'owner-limit-reached',
                                reason: 'dependency resolved but the explicit owner round limit still needs owner action',
                            },
                        }),
                        changed: true,
                        startAttempt: false,
                        reason: 'explicit owner round limit remains binding',
                    };
                }
                record = withDefined(record, {
                    state: 'READY',
                    blocker: undefined,
                    nextDueAt: now,
                    nextAction: 'Owner input resolved the validated dependency; continue eligible work automatically.',
                    lastDecision: {
                        at: now,
                        code: 'dependency-cleared',
                        reason: 'owner input verified as resolving the dependency',
                    },
                });
                changed = true;
                if (goal.phase === 'blocked') {
                    return {
                        record,
                        changed: true,
                        startAttempt: false,
                        goalAction: { kind: 'resume' },
                        reason: 'owner input resolved dependency',
                    };
                }
            }
            else {
                return {
                    record: withDefined(record, {
                        lastDecision: {
                            at: now,
                            code: 'dependency-unresolved',
                            reason: 'owner input did not establish resolution of the required action',
                        },
                    }),
                    changed: true,
                    startAttempt: false,
                    reason: 'validated owner dependency remains unresolved; no missing authority granted',
                };
            }
        }
    }
    // 4. Reconcile an outstanding attempt against authoritative evidence.
    if (record.attempt !== undefined) {
        const attempt = record.attempt;
        if (event.kind === 'attempt-admitted') {
            if (event.attemptId !== undefined && event.attemptId !== attempt.id) {
                return { record, changed, startAttempt: false, reason: 'stale admission ignored' };
            }
            record = withDefined(record, {
                state: 'RUNNING',
                attempt: {
                    ...attempt,
                    status: 'admitted',
                    admittedAt: now,
                    ...(event.turn === undefined ? {} : { turn: event.turn }),
                },
                lastDecision: {
                    at: now,
                    code: 'attempt-admitted',
                    reason: `attempt ${attempt.id} admitted as native goal round ${attempt.round}`,
                },
            });
            return { record, changed: true, startAttempt: false, reason: 'attempt admitted' };
        }
        if (event.kind === 'round-end') {
            if (event.attemptId !== undefined && event.attemptId !== attempt.id) {
                return { record, changed, startAttempt: false, reason: 'stale round result ignored' };
            }
            if (attempt.status === 'queued' &&
                event.outcome !== 'queue-rejected' &&
                event.outcome !== 'prompt-rejected') {
                return {
                    record,
                    changed,
                    startAttempt: false,
                    reason: 'round-end for an unadmitted attempt ignored',
                };
            }
            const settled = settleAttempt(record);
            let progress = record.progress;
            for (const item of event.evidence ?? [])
                progress = boundedPush(progress, item);
            record = withDefined(settled, {
                progress,
                lastDecision: {
                    at: now,
                    code: 'attempt-settled',
                    reason: `attempt ${attempt.id} settled with ${event.outcome}`,
                },
            });
            if (event.effects !== undefined && event.effects.length > 0) {
                const merged = mergeUncertainEffects(record.uncertainEffects, event.effects);
                if (merged !== undefined)
                    record = withDefined(record, { uncertainEffects: merged });
            }
            record = clearUncertainResources(record, event.verifiedResources);
            if (event.outcome === 'aborted-user') {
                record = withDefined(record, {
                    state: 'PAUSED',
                    nextDueAt: undefined,
                    nextAction: undefined,
                    pausedAt: record.pausedAt ?? now,
                    stoppedAt: now,
                    lastDecision: {
                        at: now,
                        code: 'owner-stop',
                        reason: 'owner stopped the live goal round',
                    },
                });
                return {
                    record,
                    changed: true,
                    startAttempt: false,
                    goalAction: goal.phase === 'paused' ? undefined : { kind: 'pause' },
                    reason: 'durable owner Stop from aborted goal round',
                };
            }
            if (record.blocker !== undefined) {
                record = withDefined(record, {
                    state: 'WAITING_USER',
                    nextDueAt: undefined,
                    nextAction: undefined,
                    lastDecision: {
                        at: now,
                        code: 'waiting-user',
                        reason: 'validated owner-only dependency remains after the round ended',
                    },
                });
                return {
                    record,
                    changed: true,
                    startAttempt: false,
                    reason: 'validated owner dependency remains; no automatic round starts',
                };
            }
            if (event.outcome === 'completed') {
                record = applyCompletedOutcome(record, goal, now, event.evidence, event.failedApproach, event.failureDetail);
            }
            else if (event.outcome === 'queue-rejected' || event.outcome === 'prompt-rejected') {
                // The attempt did not enter a step; release the claim and schedule corrective work.
                const detail = event.detail ?? event.outcome;
                record = applyFailureOutcome(record, goal, event.outcome, detail, now, {
                    ...options,
                    ...(event.retryAfterAt === undefined ? {} : { retryAfterAt: event.retryAfterAt }),
                }, event.effects);
            }
            else if (FAILURE_OUTCOMES.has(event.outcome)) {
                record = applyFailureOutcome(record, goal, event.outcome, event.detail, now, {
                    ...options,
                    ...(event.retryAfterAt === undefined ? {} : { retryAfterAt: event.retryAfterAt }),
                }, event.effects);
            }
            record = applyPendingTechnicalWait(record, now);
            changed = true;
            // Fall through to verification/readiness.
        }
        else if (event.kind === 'reconcile' || event.kind === 'startup' || event.kind === 'timer') {
            const admission = options.admission;
            if (admission?.state === 'unavailable') {
                const due = now + (options.reconcileIntervalMs ?? DEFAULT_RECONCILE_INTERVAL_MS);
                return {
                    record,
                    changed,
                    startAttempt: false,
                    scheduleAt: due,
                    reason: 'session history unavailable; claim retained until admission can be verified',
                };
            }
            else if (admission?.state === 'not-admitted') {
                // Retry an unaccepted intent safely: no admission exists in the session log.
                // Keep the queued message while it remains pending in the live inbox.
                if (options.agentRunning === true ||
                    (options.agentRunning !== false &&
                        options.inboxHasMessage === true &&
                        attempt.leaseExpiresAt > now)) {
                    return {
                        record,
                        changed,
                        startAttempt: false,
                        reason: 'queued attempt still pending in live inbox',
                    };
                }
                record = withDefined(settleAttempt(record), {
                    state: 'READY',
                    nextDueAt: now,
                    nextAction: 'Retry the outstanding work whose goal round was never admitted.',
                    lastDecision: {
                        at: now,
                        code: 'intent-unaccepted',
                        reason: `attempt ${attempt.id} was never admitted; claim released safely`,
                    },
                });
                changed = true;
            }
            else if (admission?.state === 'admitted') {
                if (attempt.status === 'queued') {
                    record = withDefined(record, {
                        state: 'RUNNING',
                        attempt: {
                            ...attempt,
                            status: 'admitted',
                            admittedAt: now,
                            ...(admission.turn === undefined ? {} : { turn: admission.turn }),
                        },
                        lastDecision: {
                            at: now,
                            code: 'attempt-admitted',
                            reason: `attempt ${attempt.id} admission recovered from session history`,
                        },
                    });
                    changed = true;
                }
                return {
                    record,
                    changed,
                    startAttempt: false,
                    reason: 'admitted attempt reconciled; not resubmitted',
                };
            }
            else if (admission?.state === 'settled') {
                const outcome = admission.outcome ?? 'unknown';
                const detail = admission.detail ?? 'settled outcome recovered from session history';
                let progress = record.progress;
                for (const item of admission.evidence ?? [])
                    progress = boundedPush(progress, item);
                record = withDefined(settleAttempt(record), {
                    progress,
                    lastDecision: {
                        at: now,
                        code: 'attempt-settled',
                        reason: `attempt ${attempt.id} settled from session history`,
                    },
                });
                if (admission.effects !== undefined && admission.effects.length > 0) {
                    const merged = mergeUncertainEffects(record.uncertainEffects, admission.effects);
                    if (merged !== undefined)
                        record = withDefined(record, { uncertainEffects: merged });
                }
                record = clearUncertainResources(record, admission.verifiedResources);
                if (outcome === 'aborted-user') {
                    record = withDefined(record, {
                        state: 'PAUSED',
                        nextDueAt: undefined,
                        nextAction: undefined,
                        pausedAt: record.pausedAt ?? now,
                        stoppedAt: now,
                        lastDecision: {
                            at: now,
                            code: 'owner-stop',
                            reason: 'owner Stop recovered from session history',
                        },
                    });
                    return {
                        record,
                        changed: true,
                        startAttempt: false,
                        goalAction: goal.phase === 'paused' ? undefined : { kind: 'pause' },
                        reason: 'durable owner Stop recovered',
                    };
                }
                if (outcome === 'completed') {
                    record = applyCompletedOutcome(record, goal, now, admission.evidence, admission.failedApproach, admission.failureDetail);
                }
                else {
                    const settledBase = admission.settledAt ?? now;
                    const retryAfterAt = admission.retryAfterMs !== undefined && admission.retryAfterMs > 0
                        ? settledBase + admission.retryAfterMs
                        : undefined;
                    record = applyFailureOutcome(record, goal, outcome, detail, now, {
                        ...options,
                        ...(retryAfterAt === undefined ? {} : { retryAfterAt }),
                    }, admission.effects);
                }
                record = applyPendingTechnicalWait(record, now);
                changed = true;
            }
            else if (attempt.status === 'admitted' && options.inboxHasMessage === false) {
                // Admitted work without an observed closer: reconcile as interrupted and never resubmit it.
                record = settleAttempt(record);
                record = applyFailureOutcome(record, goal, 'unknown', 'admitted attempt has no recorded completion', now, options, options.admission?.effects);
                record = applyPendingTechnicalWait(record, now);
                changed = true;
            }
            else if (attempt.status === 'queued' &&
                attempt.leaseExpiresAt <= now &&
                options.inboxHasMessage !== true) {
                record = withDefined(settleAttempt(record), {
                    state: 'RETRY_WAIT',
                    nextDueAt: now + retryDelayMs(record.retryCount, options.retryDelaysMs, options.random),
                    retryCount: record.retryCount + 1,
                    nextAction: 'Reconcile the expired claim with session history; retry only work known to be unaccepted.',
                    lastDecision: {
                        at: now,
                        code: 'claim-expired',
                        reason: `attempt ${attempt.id} lease expired before admission`,
                    },
                });
                changed = true;
            }
            else {
                return { record, changed, startAttempt: false, reason: 'live attempt preserved' };
            }
        }
        else if (event.kind === 'guard-reset' ||
            event.kind === 'dependency-cleared' ||
            event.kind === 'worker-event' ||
            event.kind === 'owner-input' ||
            event.kind === 'owner-message' ||
            event.kind === 'checkpoint') {
            const providedWait = event.technicalWaitUntil ??
                options.technicalWaitUntil;
            if (event.kind === 'worker-event' && (event.detail?.trim().length ?? 0) > 0) {
                record = withDefined(record, {
                    progress: boundedPush(record.progress, `worker evidence: ${event.detail}`),
                });
                changed = true;
            }
            if (providedWait !== undefined && providedWait > now) {
                const waitUntil = Math.max(record.technicalWaitUntil ?? 0, providedWait);
                if (waitUntil !== record.technicalWaitUntil) {
                    record = withDefined(record, {
                        technicalWaitUntil: waitUntil,
                        lastDecision: {
                            at: now,
                            code: 'technical-wait',
                            reason: 'technical wait condition retained while attempt is live',
                        },
                    });
                    changed = true;
                }
            }
            // Notifications do not start a second wake while an attempt is live.
            if (attempt.status === 'admitted' &&
                options.inboxHasMessage !== true &&
                options.blockerResolved !== true) {
                return {
                    record,
                    changed,
                    startAttempt: false,
                    reason: 'live attempt preserved; notification does not start competing work',
                };
            }
        }
        else {
            return { record, changed, startAttempt: false, reason: 'live attempt preserved' };
        }
    }
    if (record.pendingBlockerCheck !== undefined &&
        record.attempt === undefined &&
        event.kind !== 'blocker-proposal') {
        const dueAt = record.pendingBlockerCheck.nextDueAt;
        record = withDefined(record, {
            state: record.state === 'PAUSED' ? 'PAUSED' : 'RETRY_WAIT',
            nextDueAt: Math.max(dueAt, now),
            nextAction: 'Retry independent blocker validation before admitting further work.',
            lastDecision: {
                at: now,
                code: 'blocker-check-retry',
                reason: 'blocker validation retry is pending',
            },
        });
        return {
            record,
            changed: true,
            startAttempt: false,
            scheduleAt: Math.max(dueAt, now),
            reason: 'blocker validation retry is pending',
        };
    }
    // 5. An independently observed dependency resolution applies before verification
    // suppression so a valid release cannot be trapped behind an obsolete wait.
    if (options.blockerResolved === true) {
        if (record.state === 'WAITING_USER' &&
            record.blocker !== undefined &&
            record.blocker.revision === goal.revision) {
            const explicitLimit = options.explicitRoundLimit ?? record.explicitRoundLimit;
            if (goal.phase === 'blocked' &&
                explicitLimit !== undefined &&
                goal.roundsStarted >= explicitLimit) {
                const ownerBlocker = {
                    category: 'authority',
                    action: `Increase the goal round limit above ${explicitLimit} or narrow the objective`,
                    ownerOnlyReason: 'The explicit owner round limit is binding and is never extended automatically',
                    alternativesChecked: ['authorized work within the current round limit'],
                    dependentWork: ['All remaining goal work beyond the explicit owner round limit'],
                    evidence: [`roundsStarted=${goal.roundsStarted}; explicit owner limit=${explicitLimit}`],
                    validatedAt: now,
                    revision: goal.revision,
                };
                return {
                    record: withDefined(record, {
                        state: 'WAITING_USER',
                        blocker: ownerBlocker,
                        nextDueAt: undefined,
                        nextAction: undefined,
                        lastDecision: {
                            at: now,
                            code: 'owner-limit-reached',
                            reason: 'dependency resolved but the explicit owner round limit still needs owner action',
                        },
                    }),
                    changed: true,
                    startAttempt: false,
                    reason: 'explicit owner round limit remains binding',
                };
            }
            record = withDefined(record, {
                state: 'READY',
                blocker: undefined,
                nextDueAt: now,
                nextAction: 'Dependency resolution observed; continue eligible work automatically.',
                lastDecision: {
                    at: now,
                    code: 'dependency-cleared',
                    reason: 'independent blocker resolver observed resolution',
                },
            });
            changed = true;
            if (goal.phase === 'blocked') {
                return {
                    record,
                    changed: true,
                    startAttempt: false,
                    goalAction: { kind: 'resume' },
                    reason: 'blocker resolution observed; resume blocked goal',
                };
            }
        }
        else if (record.outstandingDependency !== undefined) {
            record = withDefined(record, {
                outstandingDependency: undefined,
                nextAction: record.nextAction ?? 'Dependency resolved; continue the remaining accepted work.',
                lastDecision: {
                    at: now,
                    code: 'dependency-cleared',
                    reason: 'independent blocker resolver observed resolution of the outstanding dependency',
                },
            });
            changed = true;
        }
    }
    // Pending verification (including unavailable/malformed retries) never starts a model round.
    const verificationNeedsRetry = record.verification !== undefined &&
        (record.verification.result === undefined ||
            record.verification.result.unavailable === true ||
            record.verification.result.malformed === true);
    if (verificationNeedsRetry && record.verification !== undefined) {
        if (record.state === 'WAITING_USER' ||
            record.state === 'PAUSED' ||
            record.state === 'COMPLETED') {
            return {
                record,
                changed,
                startAttempt: false,
                reason: `verification suppressed in ${record.state}`,
            };
        }
        if (record.state === 'RETRY_WAIT' && (record.nextDueAt ?? now) > now) {
            return {
                record,
                changed,
                startAttempt: false,
                scheduleAt: record.nextDueAt,
                reason: 'verification retry wait not due',
            };
        }
        const next = withDefined(record, {
            state: 'READY',
            nextDueAt: now,
            attempt: undefined,
            verification: record.verification.result === undefined
                ? record.verification
                : { ...record.verification, result: undefined },
            nextAction: 'Verify the completion proposal against the accepted criteria for the current revision.',
        });
        return {
            record: next,
            changed: changed || next !== record,
            startAttempt: false,
            verify: true,
            reason: 'verification pending',
        };
    }
    // Explicit waiting/paused/completed states do not admit model rounds.
    if (record.state === 'WAITING_USER') {
        if (event.kind === 'worker-event') {
            const detail = event.detail?.trim() ?? '';
            const hasEvidence = detail.length > 0 || (event.evidence?.some((entry) => entry.trim().length > 0) ?? false);
            if (hasEvidence) {
                const technicalWait = Math.max(event.technicalWaitUntil ?? 0, options.technicalWaitUntil ?? 0);
                const existingEvidence = record.pendingWorkerEvidence ?? [];
                let nextEvidence = [...existingEvidence];
                const selectedIndex = event.pendingEvidenceIndex !== undefined &&
                    Number.isSafeInteger(event.pendingEvidenceIndex) &&
                    event.pendingEvidenceIndex >= 0 &&
                    event.pendingEvidenceIndex < existingEvidence.length
                    ? event.pendingEvidenceIndex
                    : undefined;
                const removeSelected = () => {
                    if (selectedIndex === undefined)
                        return undefined;
                    const remaining = existingEvidence.filter((_, index) => index !== selectedIndex);
                    return remaining.length === 0 ? undefined : remaining;
                };
                if (event.independentWork === true) {
                    nextEvidence = selectedIndex === undefined ? undefined : removeSelected();
                }
                else if (event.workerAssessmentComplete === true) {
                    if (event.pendingEvidenceRetry === true) {
                        nextEvidence =
                            selectedIndex === undefined ? existingEvidence.slice(1) : removeSelected();
                        if (nextEvidence?.length === 0)
                            nextEvidence = undefined;
                    }
                    else if (existingEvidence.length === 0) {
                        nextEvidence = undefined;
                    }
                }
                else if (event.workerAssessmentUnavailable === true &&
                    event.pendingEvidenceRetry === true) {
                    const targetIndex = selectedIndex ?? 0;
                    const selected = existingEvidence[targetIndex];
                    if (selected !== undefined) {
                        const failures = (selected.failures ?? 0) + 1;
                        nextEvidence = existingEvidence.map((entry, index) => index === targetIndex
                            ? {
                                ...entry,
                                failures,
                                retryAt: now + retryDelayMs(failures - 1, options.retryDelaysMs, options.random),
                            }
                            : entry);
                    }
                }
                else {
                    const candidate = {
                        ...(detail.length > 0 ? { detail } : {}),
                        ...(event.evidence === undefined ? {} : { evidence: [...event.evidence] }),
                        ...(technicalWait > 0 ? { technicalWaitUntil: technicalWait } : {}),
                        failures: 1,
                        retryAt: now + retryDelayMs(0, options.retryDelaysMs, options.random),
                    };
                    if (!existingEvidence.some((entry) => entry.detail === candidate.detail &&
                        JSON.stringify(entry.evidence ?? []) === JSON.stringify(candidate.evidence ?? [])))
                        nextEvidence = [...existingEvidence, candidate];
                    if (nextEvidence.length === 0)
                        nextEvidence = undefined;
                }
                record = withDefined(record, {
                    progress: boundedPush(record.progress, `worker evidence: ${detail || event.evidence?.join('; ')}`),
                    pendingWorkerEvidence: nextEvidence,
                });
                changed = true;
            }
            if (event.independentWork !== true) {
                const technicalWait = Math.max(event.technicalWaitUntil ?? 0, options.technicalWaitUntil ?? 0);
                if (technicalWait > now) {
                    record = withDefined(record, {
                        technicalWaitUntil: Math.max(record.technicalWaitUntil ?? 0, technicalWait),
                        lastDecision: {
                            at: now,
                            code: 'technical-wait',
                            reason: detail || 'worker reported a continuing technical wait',
                            ...(detail.length === 0 ? {} : { detail }),
                        },
                    });
                    changed = true;
                }
                return {
                    record,
                    changed,
                    startAttempt: false,
                    reason: 'worker notification does not confirm independent executable work',
                };
            }
        }
        const independentWork = event.kind === 'worker-event' &&
            event.independentWork === true &&
            ((event.detail?.trim().length ?? 0) > 0 ||
                (event.evidence?.some((entry) => entry.trim().length > 0) ?? false));
        if (independentWork && record.blocker !== undefined) {
            const dependency = { ...record.blocker, revision: goal.revision };
            const workAction = event.independentWorkAction?.trim() ||
                event.detail?.trim() ||
                event.evidence?.join('; ') ||
                'take the next executable step';
            record = withDefined(record, {
                state: 'READY',
                blocker: undefined,
                outstandingDependency: dependency,
                technicalWaitUntil: undefined,
                nextDueAt: now,
                nextAction: `Continue the confirmed independent work: ${workAction}. Do not perform the protected dependent action (${dependency.category}: ${dependency.action}) until the owner resolves it.`,
                lastDecision: {
                    at: now,
                    code: 'independent-work-available',
                    reason: 'new worker evidence shows executable independent work while the dependency remains',
                },
            });
            changed = true;
            if (goal.phase === 'blocked') {
                return {
                    record,
                    changed: true,
                    startAttempt: false,
                    goalAction: { kind: 'resume' },
                    reason: 'independent work is available; resume active phase while preserving dependency',
                };
            }
            if (goal.phase !== 'active') {
                return {
                    record,
                    changed,
                    startAttempt: false,
                    reason: 'independent work recorded while goal is not active',
                };
            }
        }
        else {
            return {
                record,
                changed,
                startAttempt: false,
                reason: 'waiting for validated owner action; no model rounds',
            };
        }
    }
    if (record.state === 'PAUSED') {
        const resumeConfirmed = event.kind === 'owner-resume' || options.ownerResumeConfirmed === true;
        if (resumeConfirmed) {
            const resolved = options.blockerResolved === true;
            if (record.blocker !== undefined && !resolved) {
                return {
                    record,
                    changed,
                    startAttempt: false,
                    reason: 'owner-only dependency remains unresolved',
                };
            }
            record = withDefined(record, {
                state: 'READY',
                blocker: undefined,
                nextDueAt: now,
                nextAction: 'Evaluate the current objective, constraints, and dependencies after explicit owner resume.',
                lastDecision: {
                    at: now,
                    code: 'owner-resumed',
                    reason: 'explicit owner resume cleared the pause',
                },
            });
            changed = true;
        }
        else {
            return {
                record,
                changed,
                startAttempt: false,
                reason: 'explicit owner pause until owner resume',
            };
        }
    }
    if (record.state === 'COMPLETED') {
        return { record, changed, startAttempt: false, reason: 'goal complete; no further rounds' };
    }
    // 6. Technical waits, guard resets, worker events, dependency resolution.
    if (event.kind === 'guard-reset' || event.kind === 'worker-event') {
        const detail = event.detail ??
            (event.kind === 'guard-reset' ? 'loop guard interrupted the round' : 'worker event');
        if (record.attempt === undefined) {
            const providedWait = Math.max(event.technicalWaitUntil ?? 0, options.technicalWaitUntil ?? 0);
            const existingWait = Math.max(record.technicalWaitUntil ?? 0, record.state === 'RETRY_WAIT' ? (record.nextDueAt ?? 0) : 0);
            const due = Math.max(providedWait, existingWait);
            if (due > now) {
                const waitAction = `Wait for the technical condition to clear, then continue with a changed approach: ${detail}`;
                record = withDefined(record, {
                    state: 'RETRY_WAIT',
                    nextDueAt: due,
                    technicalWaitUntil: due,
                    nextAction: record.nextAction ?? waitAction,
                    progress: boundedPush(record.progress, `worker or guard evidence: ${detail}`),
                    lastDecision: {
                        at: now,
                        code: 'technical-wait',
                        reason: detail,
                        ...(event.kind === 'worker-event' ? { detail } : {}),
                    },
                });
                changed = true;
                return {
                    record,
                    changed,
                    startAttempt: false,
                    scheduleAt: due,
                    reason: 'technical wait scheduled without a model call',
                };
            }
            if (record.technicalWaitUntil !== undefined) {
                record = withDefined(record, { technicalWaitUntil: undefined });
            }
            if (event.kind === 'guard-reset') {
                record = applyFailureOutcome(record, goal, 'guard-reset', detail, now, {
                    ...options,
                    ...(event.technicalWaitUntil === undefined
                        ? {}
                        : { retryAfterAt: event.technicalWaitUntil }),
                });
                changed = true;
                return {
                    record,
                    changed,
                    startAttempt: false,
                    reason: 'guard reset routed through controller retry policy',
                };
            }
            record = withDefined(record, {
                state: 'READY',
                nextDueAt: now,
                technicalWaitUntil: undefined,
                nextAction: record.nextAction !== undefined
                    ? `${record.nextAction} Worker evidence: ${detail}`
                    : `Evaluate worker evidence and take the next concrete step toward revision ${goal.revision}: ${detail}`,
                lastDecision: {
                    at: now,
                    code: 'worker-event',
                    reason: 'worker or workflow event routed through controller evaluation',
                },
            });
            changed = true;
        }
    }
    if (record.state === 'RETRY_WAIT') {
        const due = record.nextDueAt ?? now;
        if (due > now) {
            return { record, changed, startAttempt: false, scheduleAt: due, reason: 'retry wait not due' };
        }
        record = withDefined(record, {
            state: 'READY',
            nextDueAt: now,
            technicalWaitUntil: undefined,
            lastDecision: { at: now, code: 'retry-due', reason: 'scheduled retry became due' },
        });
        changed = true;
    }
    // 7. Explicit owner technical wait request on a READY goal.
    const eventTechnicalWait = 'technicalWaitUntil' in event ? event.technicalWaitUntil : undefined;
    const technicalWait = Math.max(options.technicalWaitUntil ?? 0, eventTechnicalWait ?? 0, record.technicalWaitUntil ?? 0);
    if (technicalWait > now) {
        record = withDefined(record, {
            state: 'RETRY_WAIT',
            nextDueAt: technicalWait,
            technicalWaitUntil: technicalWait,
            nextAction: record.nextAction ??
                `Wait for the external technical condition until ${formatIsoTime(technicalWait) ?? 'the scheduled time'}, then continue automatically.`,
            lastDecision: {
                at: now,
                code: 'technical-wait',
                reason: 'external technical condition can change without owner action',
            },
        });
        changed = true;
        return {
            record,
            changed,
            startAttempt: false,
            scheduleAt: technicalWait,
            reason: 'technical wait scheduled',
        };
    }
    if (record.technicalWaitUntil !== undefined) {
        record = withDefined(record, { technicalWaitUntil: undefined });
        changed = true;
    }
    // 8. Round ceiling and admission.
    if (options.historyUnavailable === true &&
        (options.explicitRoundLimit ?? record.explicitRoundLimit) === undefined &&
        record.attempt === undefined &&
        record.state !== 'WAITING_USER' &&
        record.state !== 'PAUSED' &&
        record.state !== 'COMPLETED') {
        const due = now + (options.reconcileIntervalMs ?? DEFAULT_RECONCILE_INTERVAL_MS);
        record = withDefined(record, {
            state: 'RETRY_WAIT',
            nextDueAt: due,
            nextAction: 'Session history is temporarily unavailable; deferring the technical round ceiling extension and new admissions until owner round limits can be verified from the journal.',
            lastDecision: {
                at: now,
                code: 'history-unavailable',
                reason: 'owner round authority could not be confirmed from session history',
            },
        });
        return {
            record,
            changed: true,
            startAttempt: false,
            scheduleAt: due,
            reason: 'session history unavailable; ceiling extension and admission deferred',
        };
    }
    const explicitLimit = options.explicitRoundLimit ?? record.explicitRoundLimit;
    if (explicitLimit !== undefined && goal.roundsStarted >= explicitLimit) {
        const blocker = {
            category: 'authority',
            action: `Increase the goal round limit above ${explicitLimit} or narrow the objective`,
            ownerOnlyReason: 'The explicit owner round limit is binding and is never extended automatically',
            alternativesChecked: ['authorized work within the current round limit'],
            dependentWork: ['All remaining goal work beyond the explicit owner round limit'],
            evidence: [`roundsStarted=${goal.roundsStarted}; explicit owner limit=${explicitLimit}`],
            validatedAt: now,
            revision: goal.revision,
        };
        record = withDefined(record, {
            state: 'WAITING_USER',
            blocker,
            attempt: undefined,
            nextDueAt: undefined,
            technicalWaitUntil: undefined,
            nextAction: undefined,
            lastDecision: {
                at: now,
                code: 'owner-limit-reached',
                reason: 'explicit owner round limit reached',
            },
        });
        return {
            record,
            changed: true,
            startAttempt: false,
            ...(goal.phase === 'active'
                ? {
                    goalAction: {
                        kind: 'block',
                        code: 'owner-action-required',
                        message: blockerMessage(blocker),
                    },
                }
                : {}),
            reason: 'explicit owner round limit is binding',
        };
    }
    if (goal.roundsStarted >= goal.maxGoalRounds) {
        if (options.historyUnavailable === true && record.explicitRoundLimit === undefined) {
            const due = now + (options.reconcileIntervalMs ?? DEFAULT_RECONCILE_INTERVAL_MS);
            record = withDefined(record, {
                state: 'RETRY_WAIT',
                nextDueAt: due,
                nextAction: 'Session history is temporarily unavailable; deferring the technical round ceiling extension until owner round limits can be verified from the journal.',
                lastDecision: {
                    at: now,
                    code: 'history-unavailable',
                    reason: 'owner round authority could not be confirmed from session history',
                },
            });
            return {
                record,
                changed: true,
                startAttempt: false,
                scheduleAt: due,
                reason: 'session history unavailable; ceiling extension deferred',
            };
        }
        if (record.attempt === undefined) {
            const nextCap = goal.maxGoalRounds + (options.roundCeilingIncrement ?? DEFAULT_ROUND_CEILING_INCREMENT);
            const nextAction = record.nextAction !== undefined &&
                record.nextAction.trim() !== '' &&
                !record.nextAction.startsWith('Raise the technical round ceiling')
                ? record.nextAction
                : `Raise the technical round ceiling from ${goal.maxGoalRounds} to ${nextCap} and continue the accepted objective without changing it.`;
            record = withDefined(record, {
                state: 'READY',
                nextDueAt: now,
                nextAction,
                lastDecision: {
                    at: now,
                    code: 'round-ceiling',
                    reason: 'technical DSH round ceiling managed automatically',
                },
            });
            return {
                record,
                changed: true,
                startAttempt: false,
                goalAction: { kind: 'edit-cap', maxGoalRounds: nextCap },
                reason: 'technical round ceiling raised within owner limits',
            };
        }
    }
    if (record.state !== 'READY') {
        return {
            record,
            changed,
            startAttempt: false,
            reason: `no automatic start from ${record.state}`,
        };
    }
    if (goal.phase !== 'active') {
        return {
            record,
            changed,
            startAttempt: false,
            reason: `goal phase ${goal.phase} is not active`,
        };
    }
    if (record.nextDueAt !== undefined && record.nextDueAt > now) {
        return {
            record,
            changed,
            startAttempt: false,
            scheduleAt: record.nextDueAt,
            reason: 'next action not due',
        };
    }
    const claimed = claimAttempt(record, goal, now, options);
    if (!claimed.start) {
        return {
            record: claimed.record,
            changed: changed || claimed.record !== record,
            startAttempt: false,
            reason: claimed.reason ?? 'no attempt claimed',
        };
    }
    return {
        record: claimed.record,
        changed: true,
        startAttempt: true,
        reason: claimed.reason ?? 'attempt claimed',
    };
}
/** Build the wake context for one admitted goal round. */
export function buildRoundContext(record, goal, _previous) {
    const attempt = record.attempt;
    const lines = [
        'Goal Controller round',
        `Objective: ${record.objective}`,
        `Acceptance criteria: ${record.criteria.join(' | ')}`,
        `Goal: ${goal.id} revision ${goal.revision}; attempt ${attempt?.id ?? 'pending'}; round ${attempt?.round ?? goal.roundsStarted + 1}`,
        `Execution state: ${record.state}`,
    ];
    if (record.progress.length > 0)
        lines.push(`Verified progress: ${record.progress.join(' | ')}`);
    if (record.corrections.length > 0)
        lines.push(`Corrections and unmet criteria: ${record.corrections.join(' | ')}`);
    if (record.lastFailureSignature !== undefined) {
        lines.push(`Last unsuccessful approach: ${record.lastFailureSignature}${record.repeatedFailureCount > 1 ? ' (repeated)' : ''}`);
    }
    if (record.outstandingDependency !== undefined) {
        lines.push(`Outstanding owner dependency (do not perform protected action): ${record.outstandingDependency.category}: ${record.outstandingDependency.action}`);
    }
    lines.push(`Concrete next action: ${record.nextAction ?? 'Make one concrete step toward the objective and report current evidence.'}`);
    lines.push('Report completion or an owner-only blocker only through the controller validation path; provide current evidence for every criterion.');
    return lines.join('\n');
}
export function projectStatus(record) {
    if (record === undefined)
        return { state: 'absent', phase: 'absent' };
    return {
        state: record.state,
        phase: projectPhase(record.state),
        ...(record.nextDueAt === undefined ? {} : { nextDueAt: record.nextDueAt }),
        ...(record.nextAction === undefined ? {} : { nextAction: record.nextAction }),
        ...(record.state === 'WAITING_USER' && record.blocker !== undefined
            ? { requiredOwnerAction: record.blocker.action }
            : {}),
        ...(record.attempt === undefined ? {} : { attemptId: record.attempt.id }),
        revision: record.revision,
    };
}
export function validatePersistedRecord(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return false;
    const record = value;
    if (record.v !== 1)
        return false;
    if (!nonEmptyString(record.sessionId) || typeof record.goalId !== 'string')
        return false;
    if (typeof record.revision !== 'number' ||
        !Number.isSafeInteger(record.revision) ||
        record.revision < 1)
        return false;
    if (typeof record.objective !== 'string')
        return false;
    if (!Array.isArray(record.criteria) ||
        record.criteria.length === 0 ||
        !record.criteria.every((criterion) => nonEmptyString(criterion)))
        return false;
    if (!Array.isArray(record.corrections) ||
        !record.corrections.every((entry) => typeof entry === 'string') ||
        !Array.isArray(record.progress) ||
        !record.progress.every((entry) => typeof entry === 'string'))
        return false;
    if (typeof record.state !== 'string' ||
        !EXECUTION_STATES.includes(record.state))
        return false;
    if (typeof record.retryCount !== 'number' ||
        !Number.isSafeInteger(record.retryCount) ||
        record.retryCount < 0 ||
        typeof record.repeatedFailureCount !== 'number' ||
        !Number.isSafeInteger(record.repeatedFailureCount) ||
        record.repeatedFailureCount < 0)
        return false;
    const decision = record.lastDecision;
    if (typeof decision !== 'object' ||
        decision === null ||
        !validTimestamp(decision.at) ||
        !nonEmptyString(decision.code) ||
        !nonEmptyString(decision.reason))
        return false;
    for (const field of ['nextDueAt', 'pausedAt', 'stoppedAt', 'completedAt']) {
        if (record[field] !== undefined && !validTimestamp(record[field]))
            return false;
    }
    if (record.state === 'RETRY_WAIT' && record.nextDueAt === undefined)
        return false;
    if (record.explicitRoundLimit !== undefined) {
        if (typeof record.explicitRoundLimit !== 'number' ||
            !Number.isSafeInteger(record.explicitRoundLimit) ||
            record.explicitRoundLimit < 1)
            return false;
    }
    if (record.technicalWaitUntil !== undefined) {
        if (!validTimestamp(record.technicalWaitUntil))
            return false;
    }
    if (record.blocker !== undefined) {
        const blocker = record.blocker;
        if (typeof blocker !== 'object' ||
            blocker === null ||
            typeof blocker.category !== 'string' ||
            !BLOCKER_CATEGORIES.includes(blocker.category) ||
            !nonEmptyString(blocker.action) ||
            !nonEmptyString(blocker.ownerOnlyReason) ||
            !nonEmptyStringArray(blocker.alternativesChecked) ||
            !nonEmptyStringArray(blocker.dependentWork) ||
            !nonEmptyStringArray(blocker.evidence) ||
            !Number.isSafeInteger(blocker.revision) ||
            blocker.revision !== record.revision ||
            !validTimestamp(blocker.validatedAt))
            return false;
    }
    if (record.outstandingDependency !== undefined) {
        const blocker = record.outstandingDependency;
        if (typeof blocker !== 'object' ||
            blocker === null ||
            typeof blocker.category !== 'string' ||
            !BLOCKER_CATEGORIES.includes(blocker.category) ||
            !nonEmptyString(blocker.action) ||
            !nonEmptyString(blocker.ownerOnlyReason) ||
            !nonEmptyStringArray(blocker.alternativesChecked) ||
            !nonEmptyStringArray(blocker.dependentWork) ||
            !nonEmptyStringArray(blocker.evidence) ||
            !Number.isSafeInteger(blocker.revision) ||
            blocker.revision !== record.revision ||
            !validTimestamp(blocker.validatedAt))
            return false;
    }
    if (record.state === 'WAITING_USER' && record.blocker === undefined)
        return false;
    if (record.attempt !== undefined) {
        const attempt = record.attempt;
        if (typeof attempt !== 'object' ||
            attempt === null ||
            !nonEmptyString(attempt.id) ||
            !nonEmptyString(attempt.messageId) ||
            typeof attempt.goalId !== 'string' ||
            attempt.goalId !== record.goalId ||
            typeof attempt.revision !== 'number' ||
            attempt.revision !== record.revision ||
            typeof attempt.round !== 'number' ||
            !validTimestamp(attempt.claimedAt) ||
            !validTimestamp(attempt.leaseExpiresAt) ||
            (attempt.admittedAt !== undefined && !validTimestamp(attempt.admittedAt)) ||
            (attempt.status !== 'queued' && attempt.status !== 'admitted'))
            return false;
    }
    if (record.verification !== undefined) {
        const verification = record.verification;
        if (typeof verification !== 'object' ||
            verification === null ||
            !Number.isSafeInteger(verification.proposalRevision) ||
            typeof verification.proposalRevision !== 'number' ||
            verification.proposalRevision > record.revision ||
            !validTimestamp(verification.requestedAt) ||
            !['model', 'checkpoint', 'semantic'].includes(String(verification.source)) ||
            !Array.isArray(verification.evidence) ||
            !verification.evidence.every((entry) => {
                if (typeof entry !== 'object' || entry === null)
                    return false;
                const evidence = entry;
                return (nonEmptyString(evidence.criterion) &&
                    nonEmptyString(evidence.evidence) &&
                    ['file', 'check', 'workflow', 'assessment', 'checkpoint'].includes(String(evidence.kind)));
            }))
            return false;
        if (verification.result !== undefined &&
            normalizeVerificationResult(verification.result) === undefined)
            return false;
    }
    if (record.pendingGoalAction !== undefined) {
        const action = record.pendingGoalAction;
        if (typeof action !== 'object' || action === null)
            return false;
        if (action.kind !== 'pause' && action.kind !== 'resume' && action.kind !== 'edit-cap')
            return false;
        if (action.kind === 'edit-cap' &&
            (typeof action.maxGoalRounds !== 'number' ||
                !Number.isSafeInteger(action.maxGoalRounds) ||
                action.maxGoalRounds < 1))
            return false;
        if (action.kind === 'resume' &&
            action.independent !== undefined &&
            typeof action.independent !== 'boolean')
            return false;
        if (action.kind === 'resume' &&
            action.independent === true &&
            (record.outstandingDependency === undefined || !nonEmptyString(record.nextAction)))
            return false;
    }
    if (record.pendingWorkerEvidence !== undefined) {
        if (!Array.isArray(record.pendingWorkerEvidence))
            return false;
        for (const item of record.pendingWorkerEvidence) {
            if (typeof item !== 'object' || item === null)
                return false;
            const pending = item;
            if (pending.detail !== undefined && typeof pending.detail !== 'string')
                return false;
            if (pending.evidence !== undefined &&
                (!Array.isArray(pending.evidence) ||
                    !pending.evidence.every((entry) => typeof entry === 'string')))
                return false;
            if (pending.technicalWaitUntil !== undefined && !validTimestamp(pending.technicalWaitUntil))
                return false;
            if (pending.failures !== undefined &&
                (typeof pending.failures !== 'number' ||
                    !Number.isSafeInteger(pending.failures) ||
                    pending.failures < 0))
                return false;
            if (pending.retryAt !== undefined && !validTimestamp(pending.retryAt))
                return false;
        }
    }
    if (record.restoreMaxGoalRounds !== undefined) {
        if (typeof record.restoreMaxGoalRounds !== 'number' ||
            !Number.isSafeInteger(record.restoreMaxGoalRounds) ||
            record.restoreMaxGoalRounds < 1)
            return false;
    }
    if (record.pendingBlockerCheck !== undefined) {
        if (typeof record.pendingBlockerCheck !== 'object' ||
            record.pendingBlockerCheck === null ||
            Array.isArray(record.pendingBlockerCheck))
            return false;
        const pending = record.pendingBlockerCheck;
        if (typeof pending.proposal !== 'object' ||
            pending.proposal === null ||
            Array.isArray(pending.proposal) ||
            !validTimestamp(pending.nextDueAt))
            return false;
    }
    return true;
}
