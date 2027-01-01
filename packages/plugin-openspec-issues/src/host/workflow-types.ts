export type Phase = 'explore' | 'propose' | 'apply' | 'archive'

export const PHASES: readonly Phase[] = ['explore', 'propose', 'apply', 'archive']

export const INTENT_LABELS: Readonly<Record<Phase, string>> = {
  explore: 'openspec-explore',
  propose: 'openspec-propose',
  apply: 'openspec-apply',
  archive: 'openspec-archive',
}

export const REVIEW_LABEL: Readonly<Record<Phase, string>> = {
  explore: 'openspec-explore-review',
  propose: 'openspec-propose-review',
  apply: 'openspec-apply-review',
  archive: 'openspec-archive-review',
}

export const DONE_LABEL: Readonly<Record<Phase, string>> = {
  explore: 'openspec-explore-done',
  propose: 'openspec-propose-done',
  apply: 'openspec-apply-done',
  archive: 'openspec-archive-done',
}

export const ATTENTION_LABEL = 'openspec-attention'

export const SKILL_BY_PHASE: Readonly<Record<Phase, string>> = {
  explore: 'openspec-explore',
  propose: 'openspec-propose',
  apply: 'openspec-apply-change',
  archive: 'openspec-archive-change',
}
