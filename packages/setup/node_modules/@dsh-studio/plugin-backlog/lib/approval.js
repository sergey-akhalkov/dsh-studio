/**
 * The owner's standard GitHub review is the one approval. The app's own and
 * foreign reviews never count, and a review of an earlier head is stale.
 */
import { isAppAccount } from './github.js';
/** The accepted owner review, or undefined when nothing qualifies. */
export function ownerApprovalOf(input) {
    if (input.ownerLogin === '' || input.appLogin === '' || input.ownerLogin === input.appLogin) {
        return undefined;
    }
    const presentedAt = Date.parse(input.presentation.presentedAt);
    if (Number.isNaN(presentedAt))
        return undefined;
    let accepted;
    for (const review of input.reviews) {
        if (review.state !== 'APPROVED')
            continue;
        if (isAppAccount(review.user, {
            login: input.appLogin,
            ...(input.appId === undefined ? {} : { id: input.appId }),
        })) {
            continue;
        }
        if (review.user.login !== input.ownerLogin)
            continue;
        if (review.commit_id !== input.presentation.headSha)
            continue;
        if (input.processedReviewIds?.has(review.id) === true)
            continue;
        const submittedAt = Date.parse(review.submitted_at);
        if (Number.isNaN(submittedAt) || submittedAt < presentedAt)
            continue;
        // Recency comes from the submission time: a string review id has no order.
        if (accepted === undefined || submittedAt > Date.parse(accepted.submitted_at)) {
            accepted = review;
        }
    }
    return accepted;
}
/** Whether a review or comment was authored by the automation app itself. */
export function isAppAuthored(entry, appLogin, appId) {
    const account = entry?.user;
    if (account === undefined)
        return false;
    return isAppAccount(account, { login: appLogin, ...(appId === undefined ? {} : { id: appId }) });
}
