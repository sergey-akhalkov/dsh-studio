/**
 * The Session-ID lookup shared by the Host and the Client halves. Identity is
 * the Session ID alone: titles are display text, never an identity source, so
 * an ordinary root and a coordinator may share the same title.
 *
 * This module is browser-safe: no Node imports, no DSH imports, no I/O.
 */
/** Read-only Host route the Client polls for the current coordinator Session IDs. */
export declare const COORDINATOR_SESSIONS_PATH = "/api/coordinator/sessions";
/** Most Session IDs one batch read may name. */
export declare const MAX_LOOKUP_SESSIONS = 100;
/** Exact title of coordinator `number` for a workspace display label. */
export declare function coordinatorTitle(workspaceLabel: string, number: number): string;
/** The batch read URL for the given Session IDs, deduplicated and bounded. */
export declare function coordinatorSessionsUrl(sessionIds: Iterable<string>): string;
/** The requested Session IDs the Host reports as current coordinators, in request order. */
export declare function coordinatorIdsFor(requested: Iterable<string>, coordinators: Iterable<string>): string[];
/** Whether one row's Session is a current coordinator; an absent row ID never matches. */
export declare function isCoordinatorId(coordinators: ReadonlySet<string>, sessionId: string | undefined): boolean;
/** Decode the route's untrusted body; a malformed body reads as no coordinators. */
export declare function decodeCoordinatorIds(body: unknown): string[];
