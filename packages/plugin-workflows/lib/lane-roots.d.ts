/**
 * The worktree-root reservation both installed lane guards share. It is a
 * workspace file so a workflows-only installation (no goal-continuity) and a
 * full installation see the same record; the format is duplicated in
 * `plugin-workflows` on purpose, because the two plugins never import each
 * other at runtime.
 *
 * Every transaction holds a filesystem lock directory shared by both copies.
 * A failed read, a malformed document, or a failed write is an error the guard
 * must refuse on: an unverified reservation never authorizes a writer.
 */
export declare const LANE_ROOTS_PATH = ".dsh/lane-roots.json";
/** One reserved root: pending until its child starts, released on failure or exit. */
export interface LaneRootReservation {
    readonly root: string;
    readonly callId: string;
    readonly laneKey: string;
    readonly session: string;
    /** The change and delivery lane this write reservation belongs to. */
    readonly change?: string;
    readonly lane?: string;
    /** The actual call id admitted on a retry that reused an earlier reservation. */
    readonly launchCallId?: string;
    /** A newer confirmed launch owns the lane; this superseded worker cannot deliver it. */
    readonly superseded?: boolean;
    readonly status: 'pending' | 'live';
    readonly child?: string;
    readonly at: number;
    readonly updatedAt: number;
}
/** The reservation store could not be read, locked, or written. */
export declare class LaneRootStoreError extends Error {
    readonly name = "LaneRootStoreError";
}
export type LaneRootReservationResult = {
    readonly ok: true;
    readonly store: string;
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * Reserve one canonical root for one start call. The same call may reserve
 * again; a different pending or live call on that root is denied. A storage
 * failure is thrown as `LaneRootStoreError`, so the caller refuses the launch.
 */
export declare function reserveLaneRoot(workspace: string, input: {
    readonly root: string;
    readonly callId: string;
    readonly laneKey: string;
    readonly session: string;
    readonly change?: string;
    readonly lane?: string;
}, options?: {
    readonly ownerWriter?: (path: string, text: string) => Promise<void>;
    readonly store?: string;
    /** Already verified Git common directory for a managed execution worktree. */
    readonly storeRoot?: string;
}): Promise<LaneRootReservationResult>;
/** Bind the reserved root to the live child handle once the start is observed. */
export declare function markLaneRootLive(workspace: string, callId: string, child: string, session?: string, store?: string): Promise<void>;
/** Release one call's reservation on failure or exit. */
export declare function releaseLaneRoot(workspace: string, callId: string, session?: string, store?: string): Promise<void>;
/** Release the reservation a live child held when it exits. */
export declare function releaseLaneRootByChild(workspace: string, child: string, session?: string, store?: string): Promise<void>;
/** Reserve a root, retrying briefly while another operation releases it. */
export declare function reserveLaneRootWhenFree(workspace: string, request: {
    readonly root: string;
    readonly callId: string;
    readonly laneKey: string;
    readonly session: string;
    readonly change?: string;
    readonly lane?: string;
}, options?: {
    readonly store?: string;
}): Promise<Awaited<ReturnType<typeof reserveLaneRoot>>>;
/** The repository-wide store root the lane reservations live under. */
export declare function laneRootStoreRoot(workspace: string): Promise<string>;
/** The verified root a child holds in the durable store, if any. */
/** The verified linked-worktree root a live child holds, if any. */ export declare function laneRootOfChild(workspace: string, child: string, session?: string): Promise<string | undefined>;
/** The durable reservation a live child holds, including its lane link. */
export declare function laneRootReservationOfChild(workspace: string, child: string, session?: string): Promise<LaneRootReservation | undefined>;
/**
 * Bind the actual call id admitted for an earlier reservation. The original
 * reservation must exist, and a launch already bound to another call cannot be
 * rebound.
 */
export declare function bindLaneRootLaunchCall(workspace: string, callId: string, session: string, launchCallId: string, store?: string, options?: {
    readonly allowTakeover?: boolean;
    readonly expectedLaunchCallId?: string;
    readonly lockAttempts?: number;
}): Promise<void>;
/** Mark one confirmed reservation as the current owner of its change lane. */
export declare function markLaneRootHandoffOwner(workspace: string, change: string, lane: string, reservation: string): Promise<void>;
/** All durable root reservations in this repository's shared store. */
export declare function laneRootReservations(workspace: string): Promise<readonly LaneRootReservation[]>;
export type WorktreeCheck = {
    readonly root: string;
} | {
    readonly reason: string;
};
/**
 * The canonical root of one worker `cwd`, or why it is not a distinct linked
 * worktree of the lead's repository. `cwd` resolves against the session's own
 * directory, exactly as a subagent start does. A sibling subdirectory, an
 * ordinary directory outside the project, and a path in another repository are
 * all rejected before a writer can start there.
 */
export declare function linkedWorktreeRoot(sessionCwd: string, cwd: string): Promise<WorktreeCheck>;
