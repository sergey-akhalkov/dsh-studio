import type { OwnerVerificationService } from './owner-verification.js';
import type { RemoteAgentsHostRuntime } from './runtime.js';
export declare const API_BASE = "/api/plugins/dsh-studio-remote-agents";
export declare const ROUTES: {
    readonly state: "/api/plugins/dsh-studio-remote-agents/state";
    readonly catalog: "/api/plugins/dsh-studio-remote-agents/catalog";
    readonly session: "/api/plugins/dsh-studio-remote-agents/session";
    readonly stream: "/api/plugins/dsh-studio-remote-agents/stream";
    readonly prompt: "/api/plugins/dsh-studio-remote-agents/prompt";
    readonly stop: "/api/plugins/dsh-studio-remote-agents/stop";
    readonly decision: "/api/plugins/dsh-studio-remote-agents/decision";
    readonly owner: "/api/plugins/dsh-studio-remote-agents/owner";
    readonly ownerBegin: "/api/plugins/dsh-studio-remote-agents/owner/begin";
};
interface HostContextLike {
    get(name: string): unknown;
    effect?(callback: () => () => void, label?: string): unknown;
}
/** Register all local Host routes; returns the disposer list. */
export declare function registerRemoteAgentsRoutes(ctx: HostContextLike, runtime: RemoteAgentsHostRuntime, owner: OwnerVerificationService): readonly (() => void)[];
export {};
