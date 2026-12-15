import type { CommandRunner } from './command.js';
import type { ReleaseState } from './release-state.js';
/**
 * One GitHub App escalation issue per unresolved release incident.
 *
 * The incident identity is a stable hidden marker derived from the repository
 * and the release identity (run, baseline tag, version, planned head). Before
 * creating anything the helper searches existing issues for that marker, so a
 * repeated check, a restart, or an uncertain create response never duplicates
 * the escalation. An existing incident is updated only when its substantive
 * state changes; an unreadable API leaves the escalation pending.
 */
export declare function releaseIdentityOf(state: ReleaseState): string;
/** The stable hidden marker of one repository's release incident. */
export declare function incidentMarker(repository: string, identity: string): string;
/** The substantive state that may change an incident's public payload. */
export declare function releaseIncidentSignature(state: ReleaseState): string;
export interface EnsureReleaseIncidentInput {
    readonly root: string;
    readonly repository: string;
    readonly state: ReleaseState;
    readonly now: number;
    readonly token: string;
    readonly gh: CommandRunner;
    readonly signal?: AbortSignal;
}
export type ReleaseIncidentResult = {
    readonly status: 'created' | 'updated' | 'unchanged';
    readonly marker: string;
    readonly issue: number;
    readonly url?: string;
    readonly substantive: string;
    readonly reason?: string;
} | {
    readonly status: 'pending' | 'rejected';
    readonly marker: string;
    readonly issue?: number;
    readonly url?: string;
    readonly substantive: string;
    readonly reason: string;
};
/**
 * Create or refresh the single escalation issue of one unresolved release
 * incident. The function never creates a second issue for the same marker.
 */
export declare function ensureReleaseIncident(input: EnsureReleaseIncidentInput): Promise<ReleaseIncidentResult>;
export { RELEASE_PENDING_THRESHOLD_MS, releaseMonitorDecision } from './release-monitor.js';
