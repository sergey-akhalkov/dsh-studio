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
  const authStates = new Set(['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'])
  const ownerReviews = input.reviews.filter(
    (review) =>
      review.user.login === input.ownerLogin &&
      !isAppAccount(review.user, {
        login: input.appLogin,
        ...(input.appId === undefined ? {} : { id: input.appId }),
      }),
  )
  const onHead = ownerReviews
    .map((review, index) => ({ review, index, at: Date.parse(review.submitted_at) }))
    .filter(
      ({ review, at }) =>
        Number.isFinite(at) &&
        at > presentedAt &&
        review.commit_id === input.presentation.headSha &&
        authStates.has(review.state),
    )
    .sort((left, right) => left.at - right.at || left.index - right.index)
  const latest = onHead[onHead.length - 1]
  if (latest === undefined || latest.review.state !== 'APPROVED') return undefined
  if (input.processedReviewIds?.has(latest.review.id) === true) return undefined
  const superseded = ownerReviews.some(
    (review) =>
      review.state === 'CHANGES_REQUESTED' && Date.parse(review.submitted_at) >= latest.at,
  )
  return superseded ? undefined : latest.review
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
