import { createHash } from 'node:crypto';
const DEFAULT_REVIEW_INTERVAL_MS = 60_000;
const DEFAULT_MAX_INVESTIGATIONS = 8;
/** Stable bottleneck identity from the execution and its cause identity. */
export function bottleneckIdFor(executionId, cause) {
    const digest = createHash('sha256')
        .update(`${executionId}\u0000${cause}`)
        .digest('hex')
        .slice(0, 16);
    return `bn-${digest}`;
}
function kindOf(finding) {
    return finding.kind ?? 'other';
}
function normalizeRemedies(existing, proposed) {
    const remedies = [...existing];
    if (proposed !== undefined && proposed.trim() !== '' && !remedies.includes(proposed)) {
        remedies.push(proposed);
        return { remedies, added: true };
    }
    return { remedies, added: false };
}
/**
 * Assess every unfinished unit's bottlenecks for one mandatory assessment.
 * A released cause closes; an ineffective remedy keeps original age and asks
 * for another route; progress keeps a long operation productive.
 */
export function assessBottlenecks(input) {
    const interval = Math.max(0, input.reviewIntervalMs ?? DEFAULT_REVIEW_INTERVAL_MS);
    const previous = new Map();
    for (const record of input.previous ?? []) {
        if (record.executionId === input.executionId)
            previous.set(record.id, record);
    }
    const previousByCause = new Map();
    for (const record of previous.values())
        previousByCause.set(record.cause, record);
    const outcomesByBottleneck = new Map();
    for (const outcome of input.remedyOutcomes ?? []) {
        if (!Number.isFinite(outcome.observedAt))
            continue;
        const list = outcomesByBottleneck.get(outcome.bottleneckId) ?? [];
        list.push(outcome);
        outcomesByBottleneck.set(outcome.bottleneckId, list);
    }
    const bottlenecks = [];
    const released = [];
    const resolved = [];
    const routeChanges = [];
    const seenCauses = new Set();
    for (const finding of input.findings) {
        const cause = finding.cause.trim();
        if (cause === '')
            continue;
        if (seenCauses.has(cause))
            continue;
        seenCauses.add(cause);
        const prior = previousByCause.get(cause);
        const id = prior?.id ?? bottleneckIdFor(input.executionId, cause);
        const kind = kindOf(finding);
        const ownerDecision = kind === 'owner_decision' || finding.requiresOwnerDecision === true;
        const firstObservedAt = prior?.firstObservedAt ?? input.now;
        const findingProgress = finding.progress !== undefined &&
            Number.isFinite(finding.progress.at) &&
            finding.progress.at > (prior?.lastProgressAt ?? Number.NEGATIVE_INFINITY);
        const lastProgressAt = findingProgress ? finding.progress?.at : prior?.lastProgressAt;
        const progressConfirmed = findingProgress;
        const newOutcomes = outcomesByBottleneck.get(id) ?? [];
        const ineffective = newOutcomes.filter((outcome) => outcome.outcome === 'ineffective');
        const effective = newOutcomes.filter((outcome) => outcome.outcome === 'effective');
        const { remedies } = normalizeRemedies(prior?.attemptedRemedies ?? [], finding.proposedRemedy);
        // Keep every previously recorded attempt, including ones no longer proposed.
        const attemptedRemedies = [...remedies];
        for (const outcome of newOutcomes) {
            if (outcome.remedy.trim() !== '' && !attemptedRemedies.includes(outcome.remedy)) {
                attemptedRemedies.push(outcome.remedy);
            }
        }
        const observedOutcome = finding.releaseObserved === true
            ? 'release condition observed'
            : newOutcomes.length > 0
                ? newOutcomes
                    .slice()
                    .sort((left, right) => left.observedAt - right.observedAt)
                    .map((outcome) => outcome.evidence === undefined
                    ? `${outcome.remedy}: ${outcome.outcome}`
                    : `${outcome.remedy}: ${outcome.outcome} (${outcome.evidence})`)
                    .join('; ')
                : prior?.observedOutcome;
        const record = {
            id,
            cause,
            executionId: input.executionId,
            affectedLanes: [...new Set(finding.affectedLanes)],
            firstObservedAt,
            ...(lastProgressAt === undefined || !Number.isFinite(lastProgressAt)
                ? {}
                : { lastProgressAt }),
            owner: finding.owner,
            attemptedRemedies,
            expectedReleaseCondition: finding.expectedReleaseCondition,
            ...(observedOutcome === undefined ? {} : { observedOutcome }),
            nextReviewAt: finding.nextReviewAt ?? input.now + interval,
        };
        if (finding.releaseObserved === true) {
            released.push(record);
            continue;
        }
        const stalled = !ownerDecision &&
            !progressConfirmed &&
            (finding.stalled === true || kind === 'stalled_assignment');
        const status = ownerDecision
            ? 'owner_decision'
            : progressConfirmed
                ? 'productive'
                : stalled
                    ? 'stalled'
                    : 'open';
        const latestOutcome = newOutcomes
            .slice()
            .sort((left, right) => left.observedAt - right.observedAt)
            .at(-1);
        const routeChangeRequired = !ownerDecision &&
            ineffective.length > 0 &&
            (latestOutcome === undefined || latestOutcome.outcome !== 'effective') &&
            effective.length === 0;
        if (routeChangeRequired) {
            const failed = ineffective[ineffective.length - 1];
            routeChanges.push({
                bottleneckId: id,
                cause,
                previousRemedy: failed.remedy,
                requirement: 'alternative_route_or_constraint',
            });
        }
        bottlenecks.push({
            ...record,
            kind,
            status,
            ageMs: Math.max(0, input.now - firstObservedAt),
            progressConfirmed,
            stalled,
            ownerDecision,
            routeChangeRequired,
            remedyOutcomes: newOutcomes,
        });
    }
    // An unclosed cause stays open until its release condition is confirmed;
    // absence from one assessment's findings is not evidence of release.
    for (const prior of previous.values()) {
        if (seenCauses.has(prior.cause))
            continue;
        const priorAssessed = prior;
        const kind = priorAssessed.kind ?? 'other';
        const ownerDecision = kind === 'owner_decision' || priorAssessed.ownerDecision === true;
        const outcomes = outcomesByBottleneck.get(prior.id) ?? [];
        const ineffective = outcomes.filter((outcome) => outcome.outcome === 'ineffective');
        const effective = outcomes.filter((outcome) => outcome.outcome === 'effective');
        const attemptedRemedies = [...prior.attemptedRemedies];
        for (const outcome of outcomes) {
            if (outcome.remedy.trim() !== '' && !attemptedRemedies.includes(outcome.remedy)) {
                attemptedRemedies.push(outcome.remedy);
            }
        }
        const observedOutcome = outcomes.length > 0
            ? outcomes
                .slice()
                .sort((left, right) => left.observedAt - right.observedAt)
                .map((outcome) => outcome.evidence === undefined
                ? `${outcome.remedy}: ${outcome.outcome}`
                : `${outcome.remedy}: ${outcome.outcome} (${outcome.evidence})`)
                .join('; ')
            : prior.observedOutcome;
        const stalled = !ownerDecision &&
            (priorAssessed.stalled === true ||
                priorAssessed.status === 'stalled' ||
                kind === 'stalled_assignment');
        const status = ownerDecision ? 'owner_decision' : stalled ? 'stalled' : 'open';
        const routeChangeRequired = !ownerDecision && ineffective.length > 0 && effective.length === 0;
        bottlenecks.push({
            ...prior,
            attemptedRemedies,
            ...(observedOutcome === undefined ? {} : { observedOutcome }),
            nextReviewAt: input.now + interval,
            kind,
            status,
            ageMs: Math.max(0, input.now - prior.firstObservedAt),
            progressConfirmed: false,
            stalled,
            ownerDecision,
            routeChangeRequired,
            remedyOutcomes: outcomes,
        });
    }
    const seenInvestigations = new Set();
    const investigations = [];
    let suppressedInvestigations = 0;
    const limit = Math.max(0, input.maxInvestigations ?? DEFAULT_MAX_INVESTIGATIONS);
    for (const investigation of input.investigations ?? []) {
        if (investigation.key === '' || seenInvestigations.has(investigation.key)) {
            suppressedInvestigations += 1;
            continue;
        }
        seenInvestigations.add(investigation.key);
        if (investigations.length >= limit) {
            suppressedInvestigations += 1;
            continue;
        }
        investigations.push(investigation);
    }
    return {
        assessmentId: input.assessmentId,
        executionId: input.executionId,
        bottlenecks,
        released,
        resolved,
        investigations,
        suppressedInvestigations,
        routeChanges,
    };
}
function trimmed(value) {
    const result = value?.trim();
    return result === undefined || result === '' ? undefined : result;
}
function firstOwner(...candidates) {
    for (const candidate of candidates) {
        const owner = trimmed(candidate);
        if (owner !== undefined)
            return owner;
    }
    return 'lead';
}
function sessionReviewActionId(reviewId, key) {
    return `sra-${createHash('sha256').update(`${reviewId}\u0000${key}`).digest('hex').slice(0, 16)}`;
}
/**
 * Turn validated findings and proposed actions into classified, bounded
 * SessionReviewAction records. Authorized independent lane dispatch executes
 * directly; out-of-authority actions are refused; owner decisions become
 * clarification; no-action findings produce a record with no execution or steer.
 */
export function planSessionReviewActions(input) {
    const authority = input.authority;
    const authorization = authority?.authorization;
    const remaining = { capacity: Math.max(0, Math.floor(authority?.availableCapacity ?? 0)) };
    const dispatchedLanes = new Set();
    const actions = [];
    const actionById = new Map();
    const linkedActionIds = new Map();
    const linkedProposalKeys = new Set();
    const findings = input.findings.map((finding, index) => ({ finding, index }));
    const findingIndexFor = (proposal) => {
        const findingId = trimmed(proposal.findingId);
        if (findingId !== undefined) {
            const byId = findings.find(({ finding }) => trimmed(finding.id) === findingId);
            if (byId !== undefined)
                return byId;
        }
        const obligationId = trimmed(proposal.obligationId);
        if (obligationId !== undefined) {
            const byObligation = findings.find(({ finding }) => trimmed(finding.obligationId) === obligationId);
            if (byObligation !== undefined)
                return byObligation;
        }
        const bottleneckId = trimmed(proposal.bottleneckId);
        if (bottleneckId !== undefined) {
            const byBottleneck = findings.find(({ finding }) => trimmed(finding.bottleneckId) === bottleneckId || trimmed(finding.id) === bottleneckId);
            if (byBottleneck !== undefined)
                return byBottleneck;
        }
        return undefined;
    };
    const planned = [];
    for (const proposal of input.proposals ?? []) {
        const linked = findingIndexFor(proposal);
        if (linked !== undefined)
            linkedProposalKeys.add(linked.index);
        planned.push({
            proposal,
            finding: linked?.finding,
            findingIndex: linked?.index,
        });
    }
    for (const { finding, index } of findings) {
        if (linkedProposalKeys.has(index))
            continue;
        const suggested = trimmed(finding.suggestedAction);
        planned.push({
            proposal: suggested === undefined
                ? {
                    kind: 'no_action',
                    description: trimmed(finding.title) ?? trimmed(finding.description) ?? 'Finding needs no action',
                    findingId: finding.id,
                }
                : {
                    kind: 'agent_steer',
                    description: suggested,
                    findingId: finding.id,
                    ...(finding.obligationId === undefined ? {} : { obligationId: finding.obligationId }),
                    ...(finding.bottleneckId === undefined ? {} : { bottleneckId: finding.bottleneckId }),
                },
            finding,
            findingIndex: index,
        });
    }
    const ownerDecisionObligations = new Set((input.ownerDecisionObligationIds ?? []).map((id) => id.trim()).filter((id) => id !== ''));
    for (const [proposalIndex, entry] of planned.entries()) {
        const { proposal, finding, findingIndex } = entry;
        const kind = proposal.kind;
        const proposalOwner = firstOwner(proposal.owner, finding?.owner, authority?.leadOwner);
        const description = trimmed(proposal.description) ??
            trimmed(finding?.title) ??
            trimmed(finding?.description) ??
            (kind === 'no_action' ? 'No action required' : '');
        const laneId = trimmed(proposal.laneId);
        const obligationId = trimmed(proposal.obligationId) ?? trimmed(finding?.obligationId);
        const bottleneckId = trimmed(proposal.bottleneckId) ?? trimmed(finding?.bottleneckId);
        const proposalId = trimmed(proposal.id);
        const id = sessionReviewActionId(input.reviewId, [
            String(proposalIndex),
            proposalId === undefined ? '' : `proposal:${proposalId}`,
            finding?.id ?? 'standalone',
            kind,
            laneId ?? '',
            description,
            String(findingIndex ?? ''),
        ].join('\u0000'));
        if (actionById.has(id))
            continue;
        if (findingIndex !== undefined) {
            const ids = linkedActionIds.get(findingIndex) ?? [];
            if (!ids.includes(id))
                ids.push(id);
            linkedActionIds.set(findingIndex, ids);
        }
        let delivery;
        let status = 'refused';
        let owner = proposalOwner;
        let reason;
        let blockedReason;
        const refuse = (message) => {
            status = 'refused';
            blockedReason = message;
        };
        const block = (message) => {
            status = 'blocked';
            blockedReason = message;
        };
        const obligationRequiresOwnerDecision = obligationId !== undefined && ownerDecisionObligations.has(obligationId);
        if (proposal.requiresOwnerDecision === true ||
            obligationRequiresOwnerDecision ||
            kind === 'owner_clarification') {
            delivery = 'owner_clarification';
            status = description === '' ? 'refused' : 'pending';
            if (description === '')
                blockedReason = 'owner clarification has no question or description';
        }
        else if (kind === 'no_action') {
            delivery = 'no_action';
            status = 'no_action';
        }
        else if (kind === 'dispatch_lane' ||
            kind === 'queue_worker' ||
            kind === 'unblock_dependency') {
            if (authority?.subagent === true) {
                delivery = 'agent_steer';
                status = 'pending';
                owner = firstOwner(authority.leadOwner, 'lead');
                reason = `subagent cannot execute ${kind}; request rolled up to lead`;
                if (description === '')
                    refuse('action has no description');
            }
            else {
                delivery = 'direct_mechanical';
                status = 'pending';
                const laneAuthorized = laneId !== undefined &&
                    (authority?.readyLaneIds !== undefined
                        ? authority.readyLaneIds.includes(laneId)
                        : (authorization?.units.includes(laneId) ?? false));
                if (description === '') {
                    refuse('action has no description');
                }
                else if (authorization === undefined) {
                    refuse('no authenticated execution authorization exists for this mechanical action');
                }
                else if (laneId === undefined) {
                    refuse(`${kind} requires an authorized laneId`);
                }
                else if (!laneAuthorized) {
                    refuse(authority?.unavailableLaneReasons?.[laneId] ??
                        `lane "${laneId}" is not an authorized ready independent lane`);
                }
                else if (kind === 'unblock_dependency') {
                    status = 'pending';
                }
                else if (dispatchedLanes.has(laneId)) {
                    block(`lane "${laneId}" already has a direct dispatch in this plan`);
                }
                else if (remaining.capacity <= 0) {
                    block(`no compatible capacity is available for lane "${laneId}"`);
                }
                else {
                    remaining.capacity -= 1;
                    dispatchedLanes.add(laneId);
                    status = 'pending';
                }
            }
        }
        else if (kind === 'agent_steer' || kind === 'flag_process_failure') {
            delivery = 'agent_steer';
            status = description === '' ? 'refused' : 'pending';
            if (description === '')
                blockedReason = 'action has no description';
        }
        else {
            delivery = 'no_action';
            refuse(`unsupported action kind "${String(kind)}"`);
        }
        const actionable = delivery !== 'no_action';
        const findingId = trimmed(proposal.findingId) ?? trimmed(finding?.id);
        const record = {
            id,
            kind,
            delivery,
            description: description === '' ? 'Unnamed session review action' : description,
            ...(reason === undefined ? {} : { reason }),
            owner,
            status,
            ...(obligationId === undefined ? {} : { obligationId }),
            ...(bottleneckId === undefined ? {} : { bottleneckId }),
            ...(findingId === undefined ? {} : { findingId }),
            ...(laneId === undefined ? {} : { laneId }),
            ...(actionable
                ? {
                    expectedEffect: trimmed(proposal.expectedEffect) ?? description,
                    verificationCriterion: trimmed(proposal.verificationCriterion) ??
                        (bottleneckId === undefined
                            ? 'next review verifies whether the finding is resolved or persisted'
                            : `next review verifies whether bottleneck ${bottleneckId} is released, persisted, or changed`),
                }
                : {}),
            ...(blockedReason === undefined ? {} : { blockedReason }),
            createdAt: input.createdAt,
        };
        actions.push(record);
        actionById.set(id, record);
    }
    const dispositions = [];
    for (const { finding, index } of findings) {
        const findingId = trimmed(finding.id) ?? `finding-${String(index + 1)}`;
        const ids = linkedActionIds.get(index) ?? [];
        const linked = ids
            .map((id) => actionById.get(id))
            .filter((action) => action !== undefined);
        if (linked.length === 0) {
            dispositions.push({
                findingId,
                owner: firstOwner(finding.owner, authority?.leadOwner),
                actionIds: [],
                delivery: 'no_action',
                status: 'blocked',
                blockedReason: 'finding has no owner action or no-action classification',
            });
            continue;
        }
        const primary = linked.find((action) => action.delivery !== 'no_action') ?? linked[0];
        if (primary === undefined)
            continue;
        const pending = linked.filter((action) => action.status === 'pending');
        const executed = linked.filter((action) => action.status === 'executed');
        const failed = linked.filter((action) => action.status === 'refused' || action.status === 'blocked');
        const allNoAction = linked.every((action) => action.status === 'no_action');
        const blockedReasons = failed
            .map((action) => action.blockedReason)
            .filter((value) => value !== undefined);
        const status = pending.length > 0
            ? 'pending'
            : executed.length > 0
                ? 'executed'
                : allNoAction
                    ? 'no_action'
                    : (failed[0]?.status ?? primary.status);
        const blockedReason = pending.length === 0 && executed.length === 0 && failed.length > 0
            ? blockedReasons.join('; ') || 'action was not authorized'
            : undefined;
        dispositions.push({
            findingId,
            owner: firstOwner(finding.owner, primary.owner, authority?.leadOwner),
            actionIds: ids,
            delivery: primary.delivery,
            status,
            ...(blockedReason === undefined ? {} : { blockedReason }),
        });
    }
    return {
        actions,
        executable: actions.filter((action) => action.delivery === 'direct_mechanical' && action.status === 'pending'),
        steers: actions.filter((action) => action.delivery === 'agent_steer' && action.status === 'pending'),
        ownerClarifications: actions.filter((action) => action.delivery === 'owner_clarification' && action.status === 'pending'),
        refused: actions.filter((action) => action.status === 'refused' || action.status === 'blocked'),
        findings: dispositions,
    };
}
/**
 * Stable Session Review bottleneck signature from cause and optional subject.
 */
export function sessionReviewBottleneckSignature(cause, subject) {
    const normalizedCause = cause.trim();
    const normalizedSubject = subject?.trim() ?? '';
    return normalizedSubject === '' ? normalizedCause : `${normalizedCause}::${normalizedSubject}`;
}
function sessionReviewBottleneckId(signature, rootSessionId) {
    const scope = rootSessionId === undefined || rootSessionId.trim() === '' ? '' : `${rootSessionId}\u0000`;
    return `srb-${createHash('sha256').update(`${scope}${signature}`).digest('hex').slice(0, 16)}`;
}
/**
 * Reconcile Session Review bottlenecks across reviews. Identity is derived from
 * the stable signature (or retained from a matching prior id); firstSeenAt is
 * never reset while the bottleneck remains unresolved. Observed outcomes of
 * previous remedies are emitted as released, persisted or changed.
 */
export function assessSessionReviewBottlenecks(input) {
    const previous = input.previous ?? [];
    const inputRoot = trimmed(input.rootSessionId);
    const previousBySignature = new Map();
    const previousById = new Map();
    for (const record of previous) {
        previousBySignature.set(record.signature, record);
        previousById.set(record.id, record);
    }
    const linkedRemedies = new Map();
    for (const action of input.actions ?? []) {
        if (action.status !== 'pending' && action.status !== 'executed')
            continue;
        const bottleneckId = trimmed(action.bottleneckId);
        if (bottleneckId === undefined)
            continue;
        const list = linkedRemedies.get(bottleneckId) ?? [];
        if (!list.some((entry) => entry.id === action.id))
            list.push(action);
        linkedRemedies.set(bottleneckId, list);
    }
    const matched = new Set();
    const seenSignatures = new Set();
    const bottlenecks = [];
    const outcomes = [];
    for (const observation of input.observations) {
        const cause = observation.cause.trim();
        if (cause === '')
            continue;
        const subject = trimmed(observation.subject);
        const signature = sessionReviewBottleneckSignature(cause, subject);
        if (seenSignatures.has(signature))
            continue;
        seenSignatures.add(signature);
        const observationId = trimmed(observation.id);
        const bySignature = previousBySignature.get(signature);
        const prior = bySignature !== undefined && !matched.has(bySignature.id)
            ? bySignature
            : observationId !== undefined
                ? previousById.get(observationId)
                : undefined;
        const priorUsable = prior !== undefined && !matched.has(prior.id) ? prior : undefined;
        if (priorUsable !== undefined)
            matched.add(priorUsable.id);
        const signatureChanged = priorUsable !== undefined && priorUsable.signature !== signature;
        const rootSessionId = inputRoot ?? priorUsable?.rootSessionId;
        const id = priorUsable?.id ??
            trimmed(observation.id) ??
            sessionReviewBottleneckId(signature, rootSessionId);
        const firstSeenAt = priorUsable?.firstSeenAt ?? input.now;
        const linked = linkedRemedies.get(id) ?? [];
        const linkedIds = [...new Set(linked.map((action) => action.id))];
        const latestLinked = linked.at(-1);
        const explicitRemedy = trimmed(observation.remedyActionId);
        const priorRemedy = priorUsable?.remedyActionId;
        const priorRemedyIds = [
            ...new Set([
                ...(priorUsable?.remedyActionIds ?? []),
                ...(priorRemedy === undefined ? [] : [priorRemedy]),
            ]),
        ];
        const baseRemedyIds = priorUsable === undefined || priorUsable.status === 'released' ? [] : priorRemedyIds;
        const nextRemedyActionId = explicitRemedy ?? latestLinked?.id ?? baseRemedyIds.at(-1);
        const nextRemedyActionIds = [
            ...new Set([
                ...baseRemedyIds,
                ...(explicitRemedy === undefined ? [] : [explicitRemedy]),
                ...linkedIds,
            ]),
        ];
        const expectedEffect = trimmed(observation.expectedEffect) ??
            trimmed(latestLinked?.expectedEffect) ??
            priorUsable?.expectedEffect;
        const verificationCriterion = trimmed(observation.verificationCriterion) ??
            trimmed(latestLinked?.verificationCriterion) ??
            priorUsable?.verificationCriterion;
        const description = trimmed(observation.description) ?? priorUsable?.description ?? cause;
        const owner = firstOwner(observation.owner, priorUsable?.owner);
        const evidence = trimmed(observation.evidence);
        let status;
        let newOutcome;
        const outcomeActionIds = [
            ...new Set([
                ...priorRemedyIds,
                ...(priorRemedyIds.length === 0 && priorUsable?.lastOutcome?.actionId !== undefined
                    ? [priorUsable.lastOutcome.actionId]
                    : []),
            ]),
        ];
        const emitOutcome = (outcome, evidenceFor) => {
            const ids = outcomeActionIds.length === 0 ? [undefined] : outcomeActionIds;
            for (const actionId of ids) {
                const emitted = {
                    bottleneckId: id,
                    ...(actionId === undefined ? {} : { actionId }),
                    outcome,
                    observedAt: input.now,
                    evidence: evidenceFor(actionId),
                };
                outcomes.push(emitted);
                newOutcome = emitted;
            }
        };
        if (observation.releaseObserved === true) {
            status = 'released';
            emitOutcome('released', () => evidence ?? 'release condition observed');
        }
        else if (observation.changedObserved === true || signatureChanged) {
            status = 'changed';
            if (priorUsable !== undefined &&
                (priorRemedyIds.length > 0 || observation.changedObserved === true)) {
                emitOutcome('changed', () => evidence ??
                    (signatureChanged
                        ? `bottleneck changed from "${priorUsable?.signature ?? ''}" to "${signature}"`
                        : 'bottleneck changed'));
            }
        }
        else if (priorUsable?.status === 'released') {
            // A previously released signature observed again is unresolved again;
            // retain its original identity and first-seen time.
            status = 'open';
        }
        else if (priorRemedyIds.length > 0) {
            status = 'open';
            emitOutcome('persisted', (actionId) => evidence ?? `bottleneck persisted after action ${actionId ?? ''}`);
        }
        else {
            status = 'open';
        }
        bottlenecks.push({
            id,
            signature,
            cause,
            description,
            subject: subject ?? cause,
            owner,
            firstSeenAt,
            lastSeenAt: input.now,
            status,
            ...(nextRemedyActionId === undefined ? {} : { remedyActionId: nextRemedyActionId }),
            ...(nextRemedyActionIds.length === 0 ? {} : { remedyActionIds: nextRemedyActionIds }),
            ...(expectedEffect === undefined ? {} : { expectedEffect }),
            ...(verificationCriterion === undefined ? {} : { verificationCriterion }),
            ...(newOutcome === undefined
                ? priorUsable?.lastOutcome === undefined
                    ? {}
                    : { lastOutcome: priorUsable.lastOutcome }
                : { lastOutcome: newOutcome }),
            ...(rootSessionId === undefined ? {} : { rootSessionId }),
        });
    }
    for (const prior of previous) {
        if (matched.has(prior.id))
            continue;
        bottlenecks.push(prior);
    }
    return {
        bottlenecks,
        active: bottlenecks.filter((bottleneck) => bottleneck.status !== 'released'),
        outcomes,
    };
}
function uniqueNonEmpty(values) {
    const result = [];
    for (const value of values) {
        const normalized = value.trim();
        if (normalized !== '' && !result.includes(normalized))
            result.push(normalized);
    }
    return result;
}
/**
 * Concise coverage fact persisted even when a review finds nothing: a review
 * with zero findings still records what it examined instead of only prose.
 */
export function sessionReviewCoverageFact(input) {
    const sessions = uniqueNonEmpty(input.coveredSessionIds).length;
    const obligations = uniqueNonEmpty(input.coveredObligations).length;
    const uncovered = uniqueNonEmpty(input.uncoveredObligations ?? []);
    const findings = input.findingIds?.length ?? 0;
    const actions = input.actionIds?.length ?? 0;
    const reviewId = trimmed(input.reviewId) ?? 'session review';
    const plural = (count, noun) => `${String(count)} ${noun}${count === 1 ? '' : 's'}`;
    const uncoveredFact = uncovered.length === 0
        ? '0 uncovered'
        : `${String(uncovered.length)} uncovered (${uncovered.slice(0, 3).join(', ')}${uncovered.length > 3 ? ', ...' : ''})`;
    return [
        `${reviewId} covered ${plural(sessions, 'session')} and ${plural(obligations, 'obligation')}`,
        plural(findings, 'finding'),
        uncoveredFact,
        findings === 0 ? 'no corrective action required' : `${plural(actions, 'action')} planned`,
    ].join('; ');
}
