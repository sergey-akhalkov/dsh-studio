/**
 * The owner's standard GitHub review is the one approval. The app's own and
 * foreign reviews never count, and a review of an earlier head is stale.
 */
import { type GithubAccount, isAppAccount } from './github.js'

/** The review fields the approval decision reads: the CLI may report a string id. */
export interface GithubReview {
  readonly id: number | string
  readonly user: GithubAccount & { readonly login: string }
  readonly state: string
  readonly commit_id: string
  readonly submitted_at: string
}

/** One presentation: the head and moment the monitor showed the owner. */
export interface Presentation {
  readonly headSha: string
  readonly presentedAt: string
}

/** The approval lookup inputs. */
export interface OwnerApprovalInput {
  readonly reviews: readonly GithubReview[]
  readonly ownerLogin: string
  readonly appLogin: string
  readonly presentation: Presentation
  readonly processedReviewIds?: ReadonlySet<number | string>
  readonly appId?: number | string
}

/** The accepted owner review, or undefined when nothing qualifies. */
export function ownerApprovalOf(input: OwnerApprovalInput): GithubReview | undefined {
  if (input.ownerLogin === '' || input.appLogin === '' || input.ownerLogin === input.appLogin) {
    return undefined
  }
  const presentedAt = Date.parse(input.presentation.presentedAt)
  if (Number.isNaN(presentedAt)) return undefined
  let accepted: GithubReview | undefined
  for (const review of input.reviews) {
    if (review.state !== 'APPROVED') continue
    if (
      isAppAccount(review.user, {
        login: input.appLogin,
        ...(input.appId === undefined ? {} : { id: input.appId }),
      })
    ) {
      continue
    }
    if (review.user.login !== input.ownerLogin) continue
    if (review.commit_id !== input.presentation.headSha) continue
    if (input.processedReviewIds?.has(review.id) === true) continue
    const submittedAt = Date.parse(review.submitted_at)
    if (Number.isNaN(submittedAt) || submittedAt <= presentedAt) continue
    // Recency comes from the submission time: a string review id has no order.
    if (accepted === undefined || submittedAt > Date.parse(accepted.submitted_at)) {
      accepted = review
    }
  }
  if (accepted === undefined) return undefined
  const superseded = input.reviews.some(
    (review) =>
      review.user.login === input.ownerLogin &&
      review.state === 'CHANGES_REQUESTED' &&
      Date.parse(review.submitted_at) >= Date.parse(accepted.submitted_at),
  )
  return superseded ? undefined : accepted
}

/** Whether a review or comment was authored by the automation app itself. */
export function isAppAuthored(
  entry: { readonly user?: GithubAccount } | undefined,
  appLogin: string,
  appId?: number | string,
): boolean {
  const account = entry?.user
  if (account === undefined) return false
  return isAppAccount(account, { login: appLogin, ...(appId === undefined ? {} : { id: appId }) })
}
