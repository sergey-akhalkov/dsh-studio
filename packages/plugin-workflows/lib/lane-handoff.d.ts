import type { IntegrationLaneDelivery } from './integration-readiness.js';
export type LaneHandoffRead = {
    readonly ok: true;
    readonly deliveries: readonly (IntegrationLaneDelivery & {
        readonly assignment?: string;
    })[];
} | {
    readonly ok: false;
    readonly reason: string;
};
export declare function laneHandoffPath(change: string): string;
/** Read one change's persisted lane handoff; a missing file is an empty handoff. */
export declare function readLaneHandoff(workspace: string, change: string): Promise<LaneHandoffRead>;
/**
 * Read the handoff and match each active write reservation for this change to
 * the exact assignment and reservation that owns it. A missing or mismatched
 * handoff entry stays an unfinished dispatched lane.
 */
export declare function readLaneHandoffWithReservations(workspace: string, change: string): Promise<LaneHandoffRead>;
export type LaneHandoffWrite = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: string;
};
/** Record one dispatched worker lane; it has no delivered head yet. */
export declare function recordLaneDispatch(workspace: string, change: string, lane: string, assignment?: string, reservation?: string): Promise<LaneHandoffWrite>;
/**
 * Persist a provisional assignment for one reserved launch. The assignment is
 * the reservation's call id and the entry remembers the delivered state it
 * displaced so a confirmed launch failure can restore that state.
 */
export declare function recordProvisionalLaneDispatch(workspace: string, change: string, lane: string, reservation: string): Promise<LaneHandoffWrite>;
/**
 * Roll back only the provisional assignment owned by this reservation. A
 * confirmed or newer assignment is untouched; the displaced delivered entry is
 * restored, or the entry is removed when none existed.
 */
export declare function rollbackProvisionalLaneDispatch(workspace: string, change: string, lane: string, reservation: string): Promise<LaneHandoffWrite>;
/** Record the delivered head of one dispatched lane. */
export declare function recordLaneDelivery(workspace: string, change: string, lane: string, head: string, assignment?: string, reservation?: string): Promise<LaneHandoffWrite>;
