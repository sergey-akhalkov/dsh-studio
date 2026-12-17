import type { GithubApi } from './github.js';
import { type ClaimRecord } from './state.js';
/**
 * The cross-run implementation claim. The full ref
 * `refs/heads/automation/claim/<change>` is created through the GitHub Create
 * Reference API, which fails when the ref exists, so two runs cannot both own
 * one change. The lease is recorded before the create; a crashed lease expires
 * and the next run deletes the stale ref.
 */
/** The full ref prefix one change claim uses. */
export declare const CLAIM_REF_PREFIX = "refs/heads/automation/claim/";
/** The default claim lease when a record did not carry its own duration. */
export declare const DEFAULT_CLAIM_TTL_MS: number;
/** The full claim ref of one change. */
export declare function claimRef(change: string): string;
export interface RemoteRef {
    readonly status: number;
    readonly ref?: string;
    readonly sha?: string;
}
export interface ClaimRefInput {
    readonly repository: string;
    readonly change: string;
    readonly token: string;
    readonly api: GithubApi;
    readonly signal?: AbortSignal;
}
/** Read the existing claim ref; 404 means the ref is absent. */
export declare function readClaimRef(input: ClaimRefInput): Promise<RemoteRef>;
export interface ClaimCreateInput {
    readonly root: string;
    readonly repository: string;
    readonly change: string;
    readonly sha: string;
    readonly runId: string;
    readonly ttlMs: number;
    readonly token: string;
    readonly api: GithubApi;
    readonly now?: number;
    readonly signal?: AbortSignal;
}
export type ClaimCreateResult = {
    readonly created: true;
    readonly claim: ClaimRecord;
} | {
    readonly created: false;
    readonly reason: 'claimed';
    readonly claim: ClaimRecord;
} | {
    readonly created: false;
    readonly reason: 'ref-exists';
    readonly status: number;
};
/**
 * Create or take over a change claim. A live claim is refused untouched; a
 * same-run claim whose Create Reference response was lost is compared with the
 * existing ref before anything is re-created, so a crashed response can never
 * orphan the ref or delete the record. An expired claim releases its stale ref
 * first, then records the new run and lease before the Create Reference call.
 */
export declare function createClaim(input: ClaimCreateInput): Promise<ClaimCreateResult>;
export interface ClaimReleaseInput {
    readonly root: string;
    readonly repository: string;
    readonly change: string;
    readonly token: string;
    readonly api: GithubApi;
    readonly runId?: string;
    /** The exact claim attempt being released; omitted, the record itself names it. */
    readonly attempt?: string;
    readonly now?: number;
    readonly signal?: AbortSignal;
    /** Confirmation that the implementation pull request and its association exist. */
    readonly confirmHandoff?: () => Promise<boolean> | boolean;
}
/**
 * Release a claim by deleting its ref; a live claim is released only by its
 * owner run, and a late release of an earlier attempt never clears a newer one.
 */
export declare function releaseClaim(input: ClaimReleaseInput): Promise<{
    readonly released: boolean;
    readonly reason?: 'absent' | 'not-owner' | 'unconfirmed' | 'mismatch';
}>;
/**
 * Renew one live, confirmed claim owned by the run. An expired or unresolved
 * claim is never revived; the owner must reconcile it instead.
 */
export declare function renewClaim(input: {
    readonly root: string;
    readonly change: string;
    readonly runId: string;
    readonly ttlMs: number;
    readonly attempt?: string;
    readonly now?: number;
}): Promise<{
    readonly renewed: true;
    readonly claim: ClaimRecord;
} | {
    readonly renewed: false;
    readonly reason: 'absent' | 'not-owner' | 'expired' | 'unresolved';
    readonly claim?: ClaimRecord;
}>;
/**
 * Whether the run still owns an active or unresolved claim in this checkout.
 * The implementation lease ends with its last claim, not with any single write.
 */
export declare function holdsOpenClaim(root: string, runId: string, now?: () => number): Promise<boolean>;
/** The live, created claim of one change, if any. */
export declare function activeClaim(root: string, change: string, now?: () => number): Promise<ClaimRecord | undefined>;
