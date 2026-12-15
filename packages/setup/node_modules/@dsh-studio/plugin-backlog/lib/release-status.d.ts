import type { CommandRunner } from './command.js';
import { type ReleaseIncidentResult } from './release-incident.js';
import { type ReleaseMonitorDecision } from './release-monitor.js';
import { type ReleasePhase, type ReleaseState, type ReleaseWorkflowRun } from './release-state.js';
export interface ReleaseTagObservation {
    readonly name: string;
    readonly exists: boolean;
    readonly target?: string;
    readonly conflict?: boolean;
}
export interface ReleaseGithubObservation {
    readonly exists: boolean;
    readonly url?: string;
    readonly uncertain?: boolean;
}
export interface ReleaseIssueObservation {
    readonly total: number;
    readonly closed: number;
    readonly open: readonly number[];
    readonly excluded: readonly number[];
    readonly uncertain: readonly number[];
}
export interface ReleaseObservation {
    readonly found: boolean;
    readonly phase: ReleasePhase | 'none';
    readonly reason: string;
    readonly head?: string;
    readonly tag?: ReleaseTagObservation;
    readonly release?: ReleaseGithubObservation;
    readonly workflowRun?: ReleaseWorkflowRun;
    readonly issues?: ReleaseIssueObservation;
    readonly incident?: string;
    readonly recoveryStage?: 'release' | 'close-issues' | 'publish';
    readonly uncertain: readonly string[];
    readonly state?: ReleaseState;
}
export interface ObserveReleaseInput {
    readonly root: string;
    readonly git: CommandRunner;
    readonly gh: CommandRunner;
    readonly token: string;
    readonly repository?: string;
    readonly state?: ReleaseState;
    readonly now?: number;
    readonly signal?: AbortSignal;
}
/**
 * Reconcile one release against remote evidence without writing any state.
 */
export declare function observeRelease(input: ObserveReleaseInput): Promise<ReleaseObservation>;
export interface StatusReleaseInput extends ObserveReleaseInput {
    readonly runId?: string;
}
export interface StatusReleaseResult {
    readonly ok: true;
    readonly found: boolean;
    readonly phase: ReleasePhase | 'none';
    readonly reason: string;
    readonly observation: ReleaseObservation;
    readonly state?: ReleaseState;
    readonly decision?: ReleaseMonitorDecision;
    readonly incident?: ReleaseIncidentResult;
}
/** Reconcile one release, persist its phase and report, and ensure one incident if needed. */
export declare function statusRelease(input: StatusReleaseInput): Promise<StatusReleaseResult>;
