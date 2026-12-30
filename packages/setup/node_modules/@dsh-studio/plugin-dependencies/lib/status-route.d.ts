import type { DependenciesRuntime } from './runtime.js';
/** The one read-only status route the settings page reads. */
export declare const DEPENDENCIES_STATUS_ROUTE = "/api/plugins/dsh-studio-dependencies/status";
export interface FetchRoute {
    readonly path: string;
    readonly methods: readonly string[];
    readonly requestBody: 'buffered';
    fetch(request: Request): Promise<Response>;
}
/** Build the read-only status Fetch route over the runtime snapshot. */
export declare function createStatusRoute(runtime: DependenciesRuntime): FetchRoute;
