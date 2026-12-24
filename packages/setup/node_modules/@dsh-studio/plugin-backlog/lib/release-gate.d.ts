import { type CommandRunner } from './command.js';
import type { BacklogConfig } from './config.js';
import { type ReleaseWindowPlan } from './release.js';
import { type ReleasePhase, type ReleaseState } from './release-state.js';
/**
 * The complete local release gate and isolated preparation.
 *
 * Preparation runs only in the dedicated automation checkout under the
 * existing checkout lock: it defers on an active review, starts from the pinned
 * remote head, validates the notes against the planned evidence, prepares the
 * tree, runs the complete local gate and issue-close preview, and creates one
 * guarded release commit whose exact tree is persisted for publication.
 */
/** The exact local gate sequence of design D6 after `release:prepare`. */
export declare const RELEASE_GATE_STEPS: readonly ["pnpm build", "pnpm validate", "pnpm reviews:check --all", "pnpm validate:composition", "pnpm validate:installer", "pnpm dogfood", "pnpm gen:check", "pnpm issues:close"];
export interface ReleaseGateCommand {
    readonly name: string;
    readonly args: readonly string[];
}
/** The pnpm argument list of each gate step; `issues:close` asks for JSON. */
export declare const RELEASE_GATE_COMMANDS: readonly ReleaseGateCommand[];
export interface ReleaseGateStage {
    readonly name: string;
    readonly ok: boolean;
    readonly exitCode: number;
    readonly detail?: string;
}
export interface ReleaseGateResult {
    readonly ok: boolean;
    readonly failedStage?: string;
    readonly stages: readonly ReleaseGateStage[];
    readonly closeout?: {
        readonly ok: boolean;
        readonly issues: readonly number[];
        readonly reason?: string;
    };
    readonly reason?: string;
}
/** Run every local release gate step in order against the prepared tree. */
export declare function runReleaseGate(input: {
    readonly root: string;
    readonly runner: CommandRunner;
    readonly expectedIssues?: readonly number[];
    readonly excludedIssues?: readonly number[];
    readonly baselineTag?: string;
    readonly signal?: AbortSignal;
}): Promise<ReleaseGateResult>;
/** The read-only live-review service the release preparation consults. */
export interface ReleaseReviewService {
    live(workspace: string): Promise<readonly unknown[]>;
}
export interface PrepareReleaseInput {
    readonly root: string;
    readonly git: CommandRunner;
    readonly gh?: CommandRunner;
    readonly runner: CommandRunner;
    readonly token?: string;
    readonly config: BacklogConfig;
    readonly reviews?: ReleaseReviewService | undefined;
    readonly runId: string;
    readonly notes?: string;
    readonly summary?: string;
    readonly repository?: string;
    readonly occurrence?: string;
    readonly lockWaitMs?: number;
    readonly now?: number;
    readonly signal?: AbortSignal;
}
export interface PrepareReleaseResult {
    readonly ok: boolean;
    readonly deferred?: boolean;
    readonly reason?: string;
    readonly phase?: ReleasePhase;
    readonly commit?: string;
    readonly tree?: string;
    readonly version?: string;
    readonly plan?: ReleaseWindowPlan;
    readonly gate?: ReleaseGateResult;
    readonly state?: ReleaseState;
}
export declare function releaseJobEnabled(config: BacklogConfig, jobId?: string): boolean;
/**
 * Prepare one validated release commit in the automation checkout.
 *
 * The checkout lock is held for the whole preparation and released before the
 * commit waits for CI; busy or foreign locks and live reviews defer without
 * touching the checkout.
 */
export declare function prepareRelease(input: PrepareReleaseInput): Promise<PrepareReleaseResult>;
