/** Authenticated Host route for the OneDev token stored in DSH credentials. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { type TodCredentialService } from './credentials.js';
export interface TodTokenRoute {
    readonly kind: 'exact';
    readonly path: string;
    readonly auth: 'required';
    readonly handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
}
/**
 * Register only GET status and POST replacement. The route carries the
 * surrounding web server's required-peer authentication; no response or error
 * contains the token.
 */
export declare function createTodTokenRoute(serviceOf: () => TodCredentialService | undefined): TodTokenRoute;
