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
export type LaneHandoffWrite = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: string;
};
/** Record one dispatched worker lane; it has no delivered head yet. */
export declare function recordLaneDispatch(workspace: string, change: string, lane: string, assignment?: string): Promise<LaneHandoffWrite>;
/** Record the delivered head of one dispatched lane. */
export declare function recordLaneDelivery(workspace: string, change: string, lane: string, head: string, assignment?: string): Promise<LaneHandoffWrite>;
