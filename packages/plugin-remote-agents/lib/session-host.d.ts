/**
 * Host session access for the bound lead session and its remote views.
 *
 * Reads live session events when the session is loaded, falls back to the
 * session-query log for a cold stored session, and delivers prompts through
 * the session controller with a durable flush. Events are reduced to the
 * small `LeadSessionEvent` wire shape; no session transcript is replicated.
 */
import type { LeadSessionHost } from './lead.js';
/** Maximum events returned by one open or stream read. */
export declare const MAX_LEAD_SESSION_EVENTS = 200;
interface SessionEventLike {
    readonly type?: unknown;
    readonly seq?: unknown;
    readonly time?: unknown;
    readonly data?: unknown;
}
export interface LeadSessionHostSurfaces {
    readonly sessions?: {
        get(sessionId: string): unknown;
        flush?(session: unknown): Promise<boolean>;
    };
    readonly controller?: {
        prompt(request: {
            readonly requestId: string;
            readonly sessionId: string;
            readonly mode: 'queue';
            readonly content: readonly {
                readonly type: 'text';
                readonly text: string;
            }[];
        }, signal: AbortSignal): Promise<unknown>;
    };
    readonly sessionQuery?: {
        readSession(sessionId: string): Promise<{
            readonly events?: readonly SessionEventLike[];
        }>;
    };
}
/** Build the Host lead-session adapter over the narrow DSH session services. */
export declare function createLeadSessionHost(surfaces: LeadSessionHostSurfaces): LeadSessionHost;
export {};
