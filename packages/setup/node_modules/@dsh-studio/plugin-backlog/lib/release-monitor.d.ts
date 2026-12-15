import type { ReleasePhase, ReleaseState } from './release-state.js';
/**
 * The release monitor's read-only decision.
 *
 * An explicit failure, a blocked or incompatible decision, or a publication
 * left pending for two hours escalates once; a transient in-progress release
 * stays under observation; terminal outcomes create no incident. The monitor
 * never prepares, builds, pushes, merges, or initiates a release.
 */
/** The two-hour pending threshold from design D9. */
export declare const RELEASE_PENDING_THRESHOLD_MS: number;
export type ReleaseMonitorAction = 'escalate' | 'observe' | 'none';
export interface ReleaseMonitorDecision {
    readonly decision: ReleaseMonitorAction;
    readonly reason: string;
}
/** Whether a release phase is still in progress. */
export declare function isUnfinishedReleasePhase(phase: ReleasePhase): boolean;
/** Decide whether one persisted release state needs an owner incident. */
export declare function releaseMonitorDecision(state: ReleaseState, now?: number): ReleaseMonitorDecision;
