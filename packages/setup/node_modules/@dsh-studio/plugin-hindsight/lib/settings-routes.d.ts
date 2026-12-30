/** Authenticated same-origin Host routes under /plugins/dsh-studio-hindsight/. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { type HindsightSettingsWorkflow } from './settings-workflow.js';
export declare const HINDSIGHT_ROUTE_BASE = "/plugins/dsh-studio-hindsight";
export declare const HINDSIGHT_ROUTES: Readonly<{
    readonly status: "/plugins/dsh-studio-hindsight/status";
    readonly credentials: "/plugins/dsh-studio-hindsight/credentials";
    readonly settings: "/plugins/dsh-studio-hindsight/settings";
    readonly initialize: "/plugins/dsh-studio-hindsight/initialize";
    readonly verifyRepository: "/plugins/dsh-studio-hindsight/repository/verify";
    readonly backupLocal: "/plugins/dsh-studio-hindsight/backup/now";
    readonly checkRemote: "/plugins/dsh-studio-hindsight/check-remote";
    readonly retryRestore: "/plugins/dsh-studio-hindsight/restore/retry";
    readonly ownerBegin: "/plugins/dsh-studio-hindsight/owner/begin";
    readonly ownerStatus: "/plugins/dsh-studio-hindsight/owner/status";
    readonly ownerCancel: "/plugins/dsh-studio-hindsight/owner/cancel";
    readonly ownerConsume: "/plugins/dsh-studio-hindsight/owner/consume";
    readonly ownerBrowserUnavailable: "/plugins/dsh-studio-hindsight/owner/browser-unavailable";
}>;
export declare const HINDSIGHT_ROUTE_METHODS: Readonly<Record<(typeof HINDSIGHT_ROUTES)[keyof typeof HINDSIGHT_ROUTES], readonly string[]>>;
export interface HindsightRouteRequest {
    readonly method: string;
    readonly url: string;
    readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
    readonly body?: unknown;
    /** Carrier authentication: false models a missing/expired peer session. */
    readonly authenticated?: boolean;
    /** Same-origin source check supplied by the Host connection service. */
    readonly sameOrigin?: boolean;
}
export interface HindsightRouteResponse {
    readonly status: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: unknown;
}
export interface HindsightSettingsRouteOptions {
    readonly workflow: HindsightSettingsWorkflow;
    readonly authorize?: (request: HindsightRouteRequest) => Promise<boolean> | boolean;
    readonly log?: (line: string) => void;
}
/**
 * Carrier-authentication aware route dispatcher. Every route is same-origin
 * only; credential values never appear in responses, errors or logs.
 */
export declare class HindsightSettingsRoutes {
    private readonly workflow;
    private readonly authorize;
    private readonly log;
    constructor(options: HindsightSettingsRouteOptions);
    handle(request: HindsightRouteRequest): Promise<HindsightRouteResponse>;
    private dispatch;
}
/**
 * Expose workflow routes through the Host web server; required-peer auth and
 * same-origin source checks are the carrier contract. A headless Host remains
 * inert.
 */
export interface HindsightWebServerLike {
    register(route: {
        readonly kind: 'exact';
        readonly path: string;
        readonly auth: 'required';
        readonly handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
    }): () => void;
}
export interface HindsightConnectionLike {
    requestRejection?(input: {
        readonly headers: IncomingMessage['headers'];
    }): {
        readonly status?: number;
        readonly message?: string;
        readonly body?: unknown;
    } | undefined;
}
export interface HindsightHostContextLike {
    get?(name: string): unknown;
    effect?(callback: () => (() => void) | undefined, label?: string): unknown;
    webServer?: unknown;
    connection?: unknown;
}
export interface CreateHindsightWebRoutesOptions {
    readonly workflow: HindsightSettingsWorkflow;
    readonly connection?: HindsightConnectionLike;
    readonly authorize?: HindsightSettingsRouteOptions['authorize'];
    readonly log?: (line: string) => void;
}
export declare function createHindsightWebRoutes(options: CreateHindsightWebRoutesOptions): Array<{
    readonly kind: 'exact';
    readonly path: string;
    readonly auth: 'required';
    readonly handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
}>;
/** Register all exact routes once the Host web server is available. */
export declare function registerHindsightSettingsRoutes(ctx: HindsightHostContextLike, workflow: HindsightSettingsWorkflow, options?: {
    readonly log?: (line: string) => void;
}): boolean;
/**
 * Register routes immediately when the Host web server is present, or wait for
 * the live webServer service when the plugin starts before that service.
 */
export declare function registerHindsightSettingsRoutesWhenAvailable(ctx: HindsightHostContextLike, workflow: HindsightSettingsWorkflow, options?: {
    readonly log?: (line: string) => void;
}): void;
