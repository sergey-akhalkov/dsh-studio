import { ATTENTION_LABEL, DONE_LABEL, INTENT_LABELS, PHASES, REVIEW_LABEL, } from './workflow-types.js';
export const OWNED_LABELS = [
    ...Object.values(INTENT_LABELS),
    ...Object.values(REVIEW_LABEL),
    ...Object.values(DONE_LABEL),
    ATTENTION_LABEL,
];
export function intentPhases(labels) {
    return PHASES.filter((phase) => labels.includes(INTENT_LABELS[phase]));
}
export function decideIntent(labels, item) {
    const phases = intentPhases(labels);
    if (phases.length === 0)
        return { kind: 'none' };
    if (phases.length > 1)
        return { kind: 'conflict', phases };
    const phase = phases[0];
    if (item === undefined)
        return { kind: 'accept', phase, nextIteration: false };
    if (item.state === 'attention') {
        if (item.sessionConfirmed !== true &&
            item.attentionReason === 'multiple OpenSpec intent labels are present') {
            return { kind: 'accept', phase, nextIteration: false };
        }
        return { kind: 'none' };
    }
    if (item.state === 'review' || (item.state === 'waiting-owner' && item.phase !== undefined)) {
        if (phase === item.phase)
            return { kind: 'none' };
        if (item.phase === 'explore')
            return { kind: 'accept', phase, nextIteration: false };
        return { kind: 'pending', phase };
    }
    if (item.state === 'done') {
        if (phase === 'archive' && item.phase === 'archive')
            return { kind: 'none' };
        if (phase === 'propose' && item.phase === 'propose') {
            return { kind: 'accept', phase, nextIteration: true };
        }
        return { kind: 'accept', phase, nextIteration: false };
    }
    if (item.state === 'working' && item.phase === phase)
        return { kind: 'none' };
    return { kind: 'accept', phase, nextIteration: false };
}
export function phasePr(item, phase, iteration) {
    return [...item.prs]
        .reverse()
        .find((entry) => entry.phase === phase && (iteration === undefined || entry.iteration === iteration));
}
export function isCurrentPlanMerged(item, targetBranch) {
    const pr = phasePr(item, 'propose', item.planIteration);
    return confirmedMerge(pr, targetBranch);
}
export function isImplementationMerged(item, targetBranch) {
    const pr = phasePr(item, 'apply', 1);
    return confirmedMerge(pr, targetBranch);
}
function confirmedMerge(pr, targetBranch) {
    return (pr !== undefined &&
        pr.state === 'merged' &&
        pr.mergeConfirmed === true &&
        pr.targetBranch === targetBranch &&
        pr.mergeCommit !== undefined);
}
export function isCurrentPhaseMergeConfirmed(item, targetBranch) {
    if (item.phase === undefined)
        return false;
    const iteration = item.phase === 'propose' ? Math.max(1, item.planIteration) : 1;
    return confirmedMerge(phasePr(item, item.phase, iteration), targetBranch);
}
export function prerequisitesMet(phase, item, targetBranch) {
    if (phase === 'apply')
        return isCurrentPlanMerged(item, targetBranch);
    if (phase === 'archive')
        return isImplementationMerged(item, targetBranch);
    return true;
}
export function labelsToAddForPublication(phase) {
    return [REVIEW_LABEL[phase]];
}
export function labelsToRemoveForCompletion(phase) {
    return [REVIEW_LABEL[phase]];
}
export function doneLabel(phase) {
    return DONE_LABEL[phase];
}
