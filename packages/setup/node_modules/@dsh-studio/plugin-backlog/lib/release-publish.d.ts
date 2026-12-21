import type { CommandRunner } from './command.js';
import { type BacklogConfig } from './config.js';
import { type ReleasePhase, type ReleaseState } from './release-state.js';
export interface RemoteResult {
    readonly ok: boolean;
    readonly sha?: string;
    readonly reason?: string;
}
/** Read one ref from the app push URL with the installation token in the environment. */
export declare function remoteRef(input: {
    readonly root: string;
    readonly git: CommandRunner;
    readonly url: string;
    readonly token: string;
    readonly ref: string;
    readonly signal?: AbortSignal;
}): Promise<RemoteResult>;
/** The current commit of `refs/heads/main` on the app push URL. */
export declare function remoteHead(input: {
    readonly root: string;
    readonly git: CommandRunner;
    readonly url: string;
    readonly token: string;
    readonly signal?: AbortSignal;
}): Promise<RemoteResult>;
/** Whether the expected release tag currently exists on the remote and where it points. */
export declare function remoteTag(input: {
    readonly root: string;
    readonly git: CommandRunner;
    readonly url: string;
    readonly token: string;
    readonly version: string;
    readonly signal?: AbortSignal;
}): Promise<{
    readonly ok: boolean;
    readonly exists: boolean;
    readonly target?: string;
    readonly reason?: string;
}>;
export type PushOutcome = {
    readonly outcome: 'accepted';
    readonly head: string;
} | {
    readonly outcome: 'not_accepted';
    readonly head: string;
} | {
    readonly outcome: 'advanced';
    readonly head: string;
} | {
    readonly outcome: 'unresolved';
    readonly reason: string;
};
/** Reconcile an attempted fast-forward push against remote `main`. */
export declare function reconcilePushOutcome(input: {
    readonly root: string;
    readonly git: CommandRunner;
    readonly url: string;
    readonly token: string;
    readonly commit: string;
    readonly expectedHead: string;
    readonly signal?: AbortSignal;
}): Promise<PushOutcome>;
export interface PublishPreparedReleaseInput {
    readonly root: string;
    readonly git: CommandRunner;
    /** The GitHub CLI seam; publication itself uses only git and the app token. */
    readonly gh?: CommandRunner;
    readonly token: string;
    readonly config?: BacklogConfig;
    readonly readConfig?: (root: string) => BacklogConfig;
    readonly jobId: string;
    readonly runId: string;
    readonly waitMs?: number;
    readonly now?: number;
    readonly signal?: AbortSignal;
}
export interface PublishPreparedReleaseResult {
    readonly ok: boolean;
    readonly accepted?: boolean;
    readonly deferred?: boolean;
    readonly pending?: boolean;
    readonly phase?: ReleasePhase;
    readonly commit?: string;
    readonly reason?: string;
    readonly state?: ReleaseState;
}
/**
 * Publish the validated release commit to `main` through the app token.
 *
 * The checkout lock is held only for the verification and push. After GitHub
 * accepts the commit the phase becomes `ci_pending` and the lock is released;
 * CI observation never holds the checkout lock.
 */
export declare function publishPreparedRelease(input: PublishPreparedReleaseInput): Promise<PublishPreparedReleaseResult>;
