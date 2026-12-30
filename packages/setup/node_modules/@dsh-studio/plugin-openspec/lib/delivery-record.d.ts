/** Confirmed PR fact stored in `reviews/delivery.json`. */
export interface DeliveryPr {
    readonly url: string;
    readonly state: 'open' | 'merged';
    readonly mergeCommit?: string;
}
export interface DeliveryRelease {
    readonly state: 'released';
    readonly version?: string;
}
export interface DeliveryRecord {
    readonly schema: 1;
    readonly planPr?: DeliveryPr;
    readonly implementationPr?: DeliveryPr;
    readonly release?: DeliveryRelease;
    readonly sync?: boolean;
}
export type PlanMergeStatus = 'current' | 'mismatch' | 'unverified';
/** Host-parsed delivery fact for one change; `legacy` means no record file exists. */
export type DeliveryFact = {
    readonly mode: 'legacy';
} | {
    readonly mode: 'invalid';
    readonly error: string;
} | {
    readonly mode: 'record';
    readonly record: DeliveryRecord;
    readonly planMerge?: PlanMergeStatus;
};
export type DeliveryParse = {
    readonly ok: true;
    readonly record: DeliveryRecord;
} | {
    readonly ok: false;
    readonly error: string;
};
/** Parse and validate one delivery record; any schema or sequence error rejects the whole file. */
export declare function parseDeliveryRecord(text: string, source?: string): DeliveryParse;
/**
 * Read one change's delivery fact. ENOENT is legacy; an existing but unreadable or invalid file is
 * invalid. Archived changes skip the active-plan merge check because their plan moved to archive.
 */
export declare function readDeliveryFact(workspace: string, change: string, archivedName?: string): Promise<DeliveryFact>;
