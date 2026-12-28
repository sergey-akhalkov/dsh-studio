/** Pure draft and mutation builder for the OpenSpec reviewer settings section. */
import {
  DEFAULT_REVIEWER_PREFERENCES,
  isReviewerId,
  REVIEW_KINDS,
  type ReviewerId,
  type ReviewerPreferences,
  type ReviewKind,
} from '../host/reviewers.ts'

export type ReviewerSettingsDraft = ReviewerPreferences

export interface ReviewerSettingsOp {
  readonly op: 'set'
  readonly path: readonly ['reviewers', ReviewKind]
  readonly value: ReviewerId
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read saved reviewer preferences from a Host config projection, defaulting absent values to Codex. */
export function reviewerDraftFromValues(value: unknown): ReviewerSettingsDraft {
  const record = isRecord(value) ? value : {}
  const reviewers = isRecord(record.reviewers) ? record.reviewers : {}
  const read = (kind: ReviewKind): ReviewerId => {
    const saved = reviewers[kind]
    return isReviewerId(saved) ? saved : DEFAULT_REVIEWER_PREFERENCES[kind]
  }
  return { spec: read('spec'), lane: read('lane'), integration: read('integration') }
}

export function sameReviewerDraft(
  left: ReviewerSettingsDraft,
  right: ReviewerSettingsDraft,
): boolean {
  return REVIEW_KINDS.every((kind) => left[kind] === right[kind])
}

/** Only changed reviewer fields are named; unrelated config is never part of the mutation. */
export function buildReviewerSettingsOps(
  draft: ReviewerSettingsDraft,
  base: ReviewerSettingsDraft,
): ReviewerSettingsOp[] {
  return REVIEW_KINDS.filter((kind) => draft[kind] !== base[kind]).map((kind) => ({
    op: 'set',
    path: ['reviewers', kind] as const,
    value: draft[kind],
  }))
}
