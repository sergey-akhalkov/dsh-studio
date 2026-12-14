/**
 * The owner's standard GitHub review is the one approval. The app's own and
 * foreign reviews never count, and a review of an earlier head is stale.
 */
import { type GithubAccount } from './github.js';
/** The review fields the approval decision reads: the CLI may report a string id. */
export interface GithubReview {
    readonly id: number | string;
    readonly user: GithubAccount & {
        readonly login: string;
    };
    readonly state: string;
    readonly commit_id: string;
    readonly submitted_at: string;
}
/** One presentation: the head and moment the monitor showed the owner. */
export interface Presentation {
    readonly headSha: string;
    readonly presentedAt: string;
}
/** The approval lookup inputs. */
export interface OwnerApprovalInput {
    readonly reviews: readonly GithubReview[];
    readonly ownerLogin: string;
    readonly appLogin: string;
    readonly presentation: Presentation;
    readonly processedReviewIds?: ReadonlySet<number | string>;
    readonly appId?: number | string;
}
/** The accepted owner review, or undefined when nothing qualifies. */
export declare function ownerApprovalOf(input: OwnerApprovalInput): GithubReview | undefined;
/** Whether a review or comment was authored by the automation app itself. */
export declare function isAppAuthored(entry: {
    readonly user?: GithubAccount;
} | undefined, appLogin: string, appId?: number | string): boolean;
