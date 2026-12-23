/** A settled record located by child handle across every session in the store. */
export type RetiredRootOwner = {
    readonly status: 'record';
    readonly session: string;
    readonly root: string;
    readonly change?: string;
    readonly lane?: string;
} | {
    readonly status: 'missing';
    readonly root?: undefined;
} | {
    readonly status: 'unreadable';
} | {
    readonly status: 'ambiguous';
};
/** The owner and root a settled child's record names, whatever session asks. */
export declare function retiredRootOfChild(workspace: string, child: string): Promise<RetiredRootOwner>;
export type RetiredRootLookup = {
    readonly status: 'root';
    readonly root: string;
    readonly change?: string;
    readonly lane?: string;
} | {
    readonly status: 'missing';
} | {
    readonly status: 'unreadable';
};
/** The root a settled child held, from the durable store. */
export declare function retiredRootOf(workspace: string, child: string, session: string): Promise<RetiredRootLookup>;
/**
 * Lanes whose settled workers were recorded for a change. A lost handoff file
 * still cannot hide these completed assignments from readiness.
 */
export declare function retiredLaneAssignments(workspace: string, change: string): Promise<{
    readonly ok: true;
    readonly lanes: readonly string[];
} | {
    readonly ok: false;
    readonly reason: string;
}>;
/** Record that a child settled in a checkout; false means the record is missing. */
export declare function rememberRetiredRoot(workspace: string, child: string, root: string, session: string, link?: {
    readonly change?: string;
    readonly lane?: string;
}): Promise<boolean>;
/** A resumed child holds its root again: its settled entry is stale. */
export declare function forgetRetiredRoot(workspace: string, child: string, session: string): Promise<void>;
