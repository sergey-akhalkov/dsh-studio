/**
 * HTTP routes the Client uses through DSH `connection.fetch`.
 *
 * The Client talks only to its local Host; this Host reads peers over the
 * authenticated mesh and owns the loopback owner verification ceremony.
 */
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
    readonly action: "/api/plugins/dsh-studio-remote-agents/action";
    readonly decision: "/api/plugins/dsh-studio-remote-agents/decision";
    readonly sessionUi: "/api/plugins/dsh-studio-remote-agents/session-ui";
    readonly owner: "/api/plugins/dsh-studio-remote-agents/owner";
    readonly ownerBegin: "/api/plugins/dsh-studio-remote-agents/owner/begin";
    readonly ownerFail: "/api/plugins/dsh-studio-remote-agents/owner/fail";
    readonly relations: "/api/plugins/dsh-studio-remote-agents/relations";
    readonly admin: "/api/plugins/dsh-studio-remote-agents/admin";
    readonly adminBegin: "/api/plugins/dsh-studio-remote-agents/admin/begin";
    readonly sessionTools: "/api/plugins/dsh-studio-remote-agents/session-tools";
};
interface HostContextLike {
    get(name: string): unknown;
    effect?(callback: () => () => void, label?: string): unknown;
}
/** Register all local Host routes; returns the disposer list. */
export declare function registerRemoteAgentsRoutes(ctx: HostContextLike, runtime: RemoteAgentsHostRuntime, owner: OwnerVerificationService): readonly (() => void)[];
export {};
