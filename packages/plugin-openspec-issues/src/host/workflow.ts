import type { WorkItemRecord } from './store.js'
import {
  ATTENTION_LABEL,
  DONE_LABEL,
  INTENT_LABELS,
  PHASES,
  type Phase,
  REVIEW_LABEL,
} from './workflow-types.js'

export const OWNED_LABELS: readonly string[] = [
  ...Object.values(INTENT_LABELS),
  ...Object.values(REVIEW_LABEL),
  ...Object.values(DONE_LABEL),
  ATTENTION_LABEL,
]

export type IntentDecision =
  | { readonly kind: 'none' }
  | { readonly kind: 'conflict'; readonly phases: readonly Phase[] }
  | { readonly kind: 'accept'; readonly phase: Phase; readonly nextIteration: boolean }
  | { readonly kind: 'pending'; readonly phase: Phase }

export function intentPhases(labels: readonly string[]): Phase[] {
  return PHASES.filter((phase) => labels.includes(INTENT_LABELS[phase]))
}

export function decideIntent(labels: readonly string[], item?: WorkItemRecord): IntentDecision {
  const phases = intentPhases(labels)
  if (phases.length === 0) return { kind: 'none' }
  if (phases.length > 1) return { kind: 'conflict', phases }
  const phase = phases[0] as Phase
  if (item === undefined) return { kind: 'accept', phase, nextIteration: false }
  if (item.state === 'attention') {
    if (
      item.sessionConfirmed !== true &&
      item.attentionReason === 'multiple OpenSpec intent labels are present'
    ) {
      return { kind: 'accept', phase, nextIteration: false }
    }
    return { kind: 'none' }
  }
  if (item.state === 'review' || (item.state === 'waiting-owner' && item.phase !== undefined)) {
    if (phase === item.phase) return { kind: 'none' }
    if (item.phase === 'explore') return { kind: 'accept', phase, nextIteration: false }
    return { kind: 'pending', phase }
  }
  if (item.state === 'done') {
    if (phase === 'archive' && item.phase === 'archive') return { kind: 'none' }
    if (phase === 'propose' && item.phase === 'propose') {
      return { kind: 'accept', phase, nextIteration: true }
    }
    return { kind: 'accept', phase, nextIteration: false }
  }
  if (item.state === 'working' && item.phase === phase) return { kind: 'none' }
  return { kind: 'accept', phase, nextIteration: false }
}

export function phasePr(
  item: WorkItemRecord,
  phase: Phase,
  iteration?: number,
): WorkItemRecord['prs'][number] | undefined {
  return [...item.prs]
    .reverse()
    .find(
      (entry) =>
        entry.phase === phase && (iteration === undefined || entry.iteration === iteration),
    )
}

export function isCurrentPlanMerged(item: WorkItemRecord, targetBranch: string): boolean {
  const pr = phasePr(item, 'propose', item.planIteration)
  return confirmedMerge(pr, targetBranch)
}

export function isImplementationMerged(item: WorkItemRecord, targetBranch: string): boolean {
  const pr = phasePr(item, 'apply', 1)
  return confirmedMerge(pr, targetBranch)
}

function confirmedMerge(
  pr: WorkItemRecord['prs'][number] | undefined,
  targetBranch: string,
): boolean {
  return (
    pr !== undefined &&
    pr.state === 'merged' &&
    pr.mergeConfirmed === true &&
    pr.targetBranch === targetBranch &&
    pr.mergeCommit !== undefined
  )
}

export function isCurrentPhaseMergeConfirmed(item: WorkItemRecord, targetBranch: string): boolean {
  if (item.phase === undefined) return false
  const iteration = item.phase === 'propose' ? Math.max(1, item.planIteration) : 1
  return confirmedMerge(phasePr(item, item.phase, iteration), targetBranch)
}

export function prerequisitesMet(
  phase: Phase,
  item: WorkItemRecord,
  targetBranch: string,
): boolean {
  if (phase === 'apply') return isCurrentPlanMerged(item, targetBranch)
  if (phase === 'archive') return isImplementationMerged(item, targetBranch)
  return true
}

export function labelsToAddForPublication(phase: Phase): string[] {
  return [REVIEW_LABEL[phase]]
}

export function labelsToRemoveForCompletion(phase: Phase): string[] {
  return [REVIEW_LABEL[phase]]
}

export function doneLabel(phase: Phase): string {
  return DONE_LABEL[phase]
}
