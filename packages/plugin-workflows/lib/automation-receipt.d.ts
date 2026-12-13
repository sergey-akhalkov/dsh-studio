import type { GitRunner } from './git.js';
import type { HostAuth } from './host-auth.js';
import { type ReceiptKind } from './receipts.js';
/**
 * The automation approval receipt. The backlog monitor reads the owner's GitHub
 * review and the pull-request checks, and this module is the Host's own gate
 * over them: it accepts only an APPROVED review by the owner on the presented
 * head, computes the plan digest from that approved commit's tree, requires the
 * strict validation and the current whole-spec `PASS` at the same digest, and
 * then signs the standard adoption receipt. The implementation job verifies the
 * same receipt read-only before it selects a change, and the archive gate
 * compares the signed digest with the current `PASS`.
 */
/** One pull-request review as GitHub reports it: the CLI may report a string id. */
export interface AutomationReview {
    readonly id: number | string;
    readonly login: string;
    readonly state: string;
    readonly commitId: string;
    readonly submittedAt: string;
}
/** One pull-request check as GitHub reports it. */
export interface AutomationCheck {
    readonly name: string;
    readonly status: string;
    readonly conclusion: string | null;
}
/** The head SHA and moment the monitor presented to the owner. */
export interface AutomationPresentation {
    readonly headSha: string;
    readonly presentedAt: string;
}
/** The latest APPROVED review by the owner on the presented head after the presentation. */
export declare function acceptedOwnerReview(input: {
    readonly reviews: readonly AutomationReview[];
    readonly presentation: AutomationPresentation;
    readonly ownerLogin: string;
    readonly appLogin: string;
}): AutomationReview | undefined;
/** Every expected check is green; an absent set is still waiting for its CI, never green. */
export declare function checksAreGreen(checks: readonly AutomationCheck[]): boolean;
/**
 * The plan digest of one change in a commit's tree, computed by the same
 * algorithm as the working-copy digest. Undefined when the commit, the change,
 * or a blob cannot be read; nothing is signed from an unreadable tree.
 */
export declare function planDigestAtCommit(input: {
    readonly workspace: string;
    readonly change: string;
    readonly commit: string;
    readonly runGit: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<string | undefined>;
/**
 * The digest recorded by the current whole-spec `PASS` record, without the
 * working-copy freshness comparison: the implementation selection reads the
 * fetched remote tree, which a local checkout behind the remote must not hide.
 */
export declare function passRecordDigest(workspace: string, change: string): Promise<string | undefined>;
/** Run `openspec validate <change> --strict` once; tests replace the seam. */
export type ValidatePlan = (workspace: string, change: string, signal?: AbortSignal) => Promise<{
    readonly ok: boolean;
    readonly detail: string;
}>;
/** The production validation runner: no shell on POSIX, a cmd shim on Windows. */
export declare const defaultValidatePlan: ValidatePlan;
export interface AutomationReceiptIssueInput {
    readonly workspace: string;
    readonly change: string;
    readonly presentation: AutomationPresentation;
    readonly reviews: readonly AutomationReview[];
    readonly checks: readonly AutomationCheck[];
    readonly ownerLogin: string;
    readonly appLogin: string;
    readonly auth: HostAuth;
    /** The git seam; the plan digest is computed from the approved commit's tree. */
    readonly runGit: GitRunner;
    readonly validate: ValidatePlan;
    readonly now?: number;
    readonly signal?: AbortSignal;
}
export type AutomationReceiptIssueResult = {
    readonly ok: true;
    readonly digest: string;
    readonly kind: ReceiptKind;
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * Verify the owner review, the approved commit tree, the strict validation,
 * the current whole-spec `PASS`, and the checks, then sign the standard
 * adoption receipt for the approved tree's plan digest. Any failed condition
 * writes nothing; a local `PASS` for another plan signs nothing.
 */
export declare function issueAutomationReceipt(input: AutomationReceiptIssueInput): Promise<AutomationReceiptIssueResult>;
export interface AutomationReceiptVerifyInput {
    readonly workspace: string;
    readonly change: string;
    readonly auth: HostAuth;
    /** The plan digest the caller expects; when absent the PASS record's digest is used. */
    readonly digest?: string;
    /** The commit whose tree must carry the signed plan, when one is known. */
    readonly commit?: string;
    readonly runGit: GitRunner;
    readonly signal?: AbortSignal;
}
export type AutomationReceiptVerification = {
    readonly ok: true;
    readonly digest: string;
    readonly kind: ReceiptKind;
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * Read-only receipt verification for the implementation selection: signature,
 * workspace, change name, and plan digest, with no write of any kind. A bad
 * signature, a digest for another plan, or a plan absent from the commit tree
 * authorizes nothing.
 */
export declare function verifyAutomationReceipt(input: AutomationReceiptVerifyInput): Promise<AutomationReceiptVerification>;
/**
 * The Host service the backlog monitor and implementation job read. The model
 * never calls it: the backlog Host tools own the GitHub reads and only they
 * reach these methods.
 */
export interface WorkflowsAutomationReceiptService {
    issue(input: Omit<AutomationReceiptIssueInput, 'auth' | 'runGit' | 'validate'>): Promise<AutomationReceiptIssueResult>;
    verify(input: Omit<AutomationReceiptVerifyInput, 'auth' | 'runGit'>): Promise<AutomationReceiptVerification>;
    planDigest(input: {
        readonly workspace: string;
        readonly change: string;
        readonly commit: string;
        readonly signal?: AbortSignal;
    }): Promise<string | undefined>;
}
export interface AutomationReceiptServiceDeps {
    /** The host key; absent means no receipt can be signed or verified. */
    readonly auth: () => Promise<HostAuth | undefined>;
    readonly runGit: GitRunner;
    readonly validate?: ValidatePlan;
    readonly now?: () => number;
}
/** Build the production service the workflows Host provides. */
export declare function createAutomationReceiptService(deps: AutomationReceiptServiceDeps): WorkflowsAutomationReceiptService;
